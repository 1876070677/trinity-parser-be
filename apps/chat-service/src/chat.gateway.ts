import { Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { AuthService } from '@libs/auth';
import { ChatService, MAX_CONTENT_LENGTH } from './chat.service';
import {
  ChatAck,
  ChatConnectErrorData,
  ChatHistoryRequest,
  ChatHistoryResponse,
  ChatMessageItem,
  ChatSinceRequest,
  ChatSinceResponse,
  ChatSocketData,
  ServerToClientEvents,
} from './chat.types';

type ChatSocket = Socket<
  Record<string, never>,
  ServerToClientEvents,
  Record<string, never>,
  Partial<ChatSocketData>
>;

// 전체 채팅방 하나
const GLOBAL_ROOM = 'global';
// 접속/이탈이 몰릴 때 인원 수 브로드캐스트를 묶는 간격
const PRESENCE_DEBOUNCE_MS = 1000;

@WebSocketGateway({ namespace: '/chat' })
export class ChatGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(ChatGateway.name);
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();
  private presenceTimer: NodeJS.Timeout | null = null;

  @WebSocketServer()
  private readonly server: Namespace<
    Record<string, never>,
    ServerToClientEvents,
    Record<string, never>,
    Partial<ChatSocketData>
  >;

  constructor(
    private readonly authService: AuthService,
    private readonly chatService: ChatService,
  ) {}

  // handshake 단계에서 액세스 토큰 검증: io('/chat', { auth: { token } })
  // 실패 시 연결 자체가 성립하지 않고 클라이언트는 connect_error로 사유를 받음
  afterInit(server: Namespace): void {
    server.use((socket: ChatSocket, next) => {
      const token = this.extractToken(socket);
      const payload = token ? this.authService.verifyToken(token) : null;

      // typ: 'access'인 토큰만 허용 (로그인 티켓, uid 없는 구버전 토큰 거부)
      if (!payload || payload.typ !== 'access' || !payload.uid) {
        const error = new Error('인증이 필요합니다.') as Error & {
          data: ChatConnectErrorData;
        };
        error.data = { code: 'UNAUTHORIZED' };
        next(error);
        return;
      }

      socket.data.uid = payload.uid;
      socket.data.displayId = this.chatService.getDisplayId(payload.uid);
      socket.data.exp = (payload as { exp?: number }).exp;
      next();
    });
  }

  // 미들웨어를 통과한(인증된) 소켓만 여기에 도달
  handleConnection(client: ChatSocket): void {
    const { displayId, exp } = client.data;
    void client.join(GLOBAL_ROOM);

    // 토큰 만료 시각에 연결 종료 (재연결 시 새 토큰 필요)
    // disconnect(false): 앞서 보낸 error 패킷이 전송된 뒤 끊기도록 전송 계층은 유지한 채 종료
    if (exp) {
      const timer = setTimeout(
        () => {
          client.emit('error', {
            message: '토큰이 만료되었습니다.',
            code: 'TOKEN_EXPIRED',
          });
          client.disconnect(false);
        },
        exp * 1000 - Date.now(),
      );
      this.expiryTimers.set(client.id, timer);
    }

    client.emit('session', { displayId: displayId as string });
    this.schedulePresenceBroadcast();
  }

  handleDisconnect(client: ChatSocket): void {
    const timer = this.expiryTimers.get(client.id);
    if (timer) {
      clearTimeout(timer);
      this.expiryTimers.delete(client.id);
    }
    this.schedulePresenceBroadcast();
  }

  // 표시 ID는 KST 날짜 기준이므로 자정에 접속 중인 소켓에 새 ID를 다시 알림
  // 각 인스턴스의 cron이 자기 인스턴스에 연결된 소켓만 처리
  @Cron('0 0 0 * * *', { timeZone: 'Asia/Seoul' })
  refreshDisplayIds(): void {
    for (const socket of this.server.sockets.values()) {
      const uid = socket.data.uid;
      if (!uid) {
        continue;
      }
      const displayId = this.chatService.getDisplayId(uid);
      socket.data.displayId = displayId;
      socket.emit('session', { displayId });
    }
  }

  @SubscribeMessage('message')
  async handleMessage(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() body: { content?: unknown },
  ): Promise<ChatAck<ChatMessageItem>> {
    const uid = client.data.uid;
    if (!uid) {
      return { success: false, message: '인증이 필요합니다.' };
    }

    const content =
      typeof body?.content === 'string' ? body.content.trim() : '';
    if (!content || content.length > MAX_CONTENT_LENGTH) {
      return {
        success: false,
        message: `메시지는 1~${MAX_CONTENT_LENGTH}자여야 합니다.`,
      };
    }

    try {
      if (!(await this.chatService.consumeRateLimit(uid))) {
        return {
          success: false,
          message: '메시지를 너무 빠르게 보내고 있습니다.',
        };
      }

      const item = await this.chatService.saveMessage(uid, content);
      this.server.to(GLOBAL_ROOM).emit('message', item);
      return { success: true, data: item };
    } catch (error) {
      this.logger.error('메시지 처리 실패', error);
      return { success: false, message: '메시지 전송에 실패했습니다.' };
    }
  }

  @SubscribeMessage('history')
  async handleHistory(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() body: ChatHistoryRequest | undefined,
  ): Promise<ChatAck<ChatHistoryResponse>> {
    if (!client.data.uid) {
      return { success: false, message: '인증이 필요합니다.' };
    }

    try {
      const data = await this.chatService.getHistory(body ?? {});
      if (!data) {
        return {
          success: false,
          code: 'ANCHOR_NOT_FOUND',
          message: '기준 메시지를 찾을 수 없습니다.',
        };
      }
      return { success: true, data };
    } catch (error) {
      this.logger.error('이력 조회 실패', error);
      return { success: false, message: '이력 조회에 실패했습니다.' };
    }
  }

  // 재연결 후 놓친 메시지 조회
  @SubscribeMessage('history:since')
  async handleSince(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() body: ChatSinceRequest | undefined,
  ): Promise<ChatAck<ChatSinceResponse>> {
    if (!client.data.uid) {
      return { success: false, message: '인증이 필요합니다.' };
    }

    try {
      const data = await this.chatService.getSince(body ?? {});
      if (!data) {
        return {
          success: false,
          code: 'ANCHOR_NOT_FOUND',
          message: '기준 메시지를 찾을 수 없습니다.',
        };
      }
      return { success: true, data };
    } catch (error) {
      this.logger.error('놓친 메시지 조회 실패', error);
      return { success: false, message: '이력 조회에 실패했습니다.' };
    }
  }

  // 일정 간격 안의 접속/이탈을 묶어서 인원 수를 한 번만 브로드캐스트
  private schedulePresenceBroadcast(): void {
    if (this.presenceTimer) {
      return;
    }
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      void this.broadcastPresence();
    }, PRESENCE_DEBOUNCE_MS);
  }

  private async broadcastPresence(): Promise<void> {
    try {
      // Redis adapter를 통해 모든 인스턴스의 소켓을 조회, 탭 여러 개는 1명으로 계산
      const sockets = await this.server.in(GLOBAL_ROOM).fetchSockets();
      const count = new Set(
        sockets.map((s) => s.data.uid).filter((uid): uid is string => !!uid),
      ).size;
      this.server.to(GLOBAL_ROOM).emit('presence', { count });
    } catch (error) {
      this.logger.error('참여 인원 조회 실패', error);
    }
  }

  private extractToken(client: ChatSocket): string | null {
    const authToken = (client.handshake.auth as { token?: unknown })?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }
    const header = client.handshake.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      return header.slice(7);
    }
    return null;
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { ChatMessage } from './entities/chat-message.entity';
import {
  ChatHistoryRequest,
  ChatHistoryResponse,
  ChatMessageItem,
  ChatSinceRequest,
  ChatSinceResponse,
} from './chat.types';
import { REDIS_CLIENT } from './redis.provider';

export const MAX_CONTENT_LENGTH = 500;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ChatService {
  // 도배 방지: uid당 RATE_LIMIT_WINDOW_SECONDS 동안 RATE_LIMIT_MAX개
  private static readonly RATE_LIMIT_MAX = 5;
  private static readonly RATE_LIMIT_WINDOW_SECONDS = 5;
  private static readonly DEFAULT_HISTORY_LIMIT = 50;
  private static readonly MAX_HISTORY_LIMIT = 100;

  constructor(
    @InjectRepository(ChatMessage)
    private readonly chatMessageRepository: Repository<ChatMessage>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // 화면 표시용 ID: 같은 날(KST)에는 같은 값, 날짜가 바뀌면 다른 값
  // uid는 256bit HMAC 값이라 표시 ID로부터 역산 불가
  getDisplayId(uid: string, now: Date = new Date()): string {
    const kstDate = new Date(now.getTime() + 9 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    return createHash('sha256')
      .update(`${uid}:${kstDate}`)
      .digest('hex')
      .slice(0, 8);
  }

  // 허용되면 true. 첫 요청에서 윈도우 TTL을 설정하는 고정 윈도우 방식
  // Redis 오류 시 제한이 풀리지 않도록 예외를 던짐 (호출부에서 전송 실패 처리)
  async consumeRateLimit(uid: string): Promise<boolean> {
    const key = `chat:rl:${uid}`;
    const results = await this.redis
      .multi()
      .set(key, 0, 'EX', ChatService.RATE_LIMIT_WINDOW_SECONDS, 'NX')
      .incr(key)
      .exec();
    const incrResult = results?.[1];
    if (!incrResult || incrResult[0]) {
      throw new Error(
        `rate limit 확인 실패: ${String(incrResult?.[0] ?? 'transaction aborted')}`,
      );
    }
    return Number(incrResult[1]) <= ChatService.RATE_LIMIT_MAX;
  }

  async saveMessage(uid: string, content: string): Promise<ChatMessageItem> {
    const message = this.chatMessageRepository.create({
      uid,
      displayId: this.getDisplayId(uid),
      content,
    });
    const saved = await this.chatMessageRepository.save(message);
    return this.toItem(saved);
  }

  // 최신순 커서 페이지네이션. 커서는 기준 메시지 id를 감싼 불투명 문자열
  // 기준 메시지가 없으면(정리됨, 잘못된 커서) null
  async getHistory(
    dto: ChatHistoryRequest,
  ): Promise<ChatHistoryResponse | null> {
    const limit = this.normalizeLimit(dto.limit);

    let messages: ChatMessageItem[];
    if (dto.cursor) {
      const anchorId = this.decodeCursor(dto.cursor);
      if (!anchorId) {
        return null;
      }
      const rows = await this.findAroundAnchor(anchorId, 'before', limit + 1);
      if (!rows) {
        return null;
      }
      messages = rows;
    } else {
      const entities = await this.chatMessageRepository
        .createQueryBuilder('msg')
        .orderBy('msg.createdAt', 'DESC')
        .addOrderBy('msg.id', 'DESC')
        .take(limit + 1)
        .getMany();
      messages = entities.map((m) => this.toItem(m));
    }

    const hasNextPage = messages.length > limit;
    if (hasNextPage) {
      messages.pop();
    }

    const nextCursor =
      hasNextPage && messages.length > 0
        ? this.encodeCursor(messages[messages.length - 1].id)
        : null;

    return { data: messages, meta: { hasNextPage, nextCursor } };
  }

  // afterId 메시지 이후에 작성된 메시지를 오래된 순으로 조회 (재연결 시 빈 구간 채우기)
  // 기준 메시지가 없으면(정리됨, 잘못된 id) null
  async getSince(dto: ChatSinceRequest): Promise<ChatSinceResponse | null> {
    const afterId = dto.afterId;
    if (!afterId || !UUID_PATTERN.test(afterId)) {
      return null;
    }
    const limit = this.normalizeLimit(dto.limit);

    const messages = await this.findAroundAnchor(afterId, 'after', limit + 1);
    if (!messages) {
      return null;
    }

    const hasMore = messages.length > limit;
    if (hasMore) {
      messages.pop();
    }

    return { data: messages, meta: { hasMore } };
  }

  // 기준 메시지의 앞(before, 최신순) 또는 뒤(after, 오래된 순) 메시지를 조회
  // 기준 행 존재 확인과 조회를 한 쿼리로 처리해, 그 사이 기준 메시지가 삭제돼도
  // "이력 없음"으로 잘못 응답하지 않음. 기준 행이 없으면 null
  // 비교는 SQL 안에서 기준 행을 직접 참조 (JS Date 왕복 시 마이크로초 손실로 누락 방지)
  private async findAroundAnchor(
    anchorId: string,
    direction: 'before' | 'after',
    take: number,
  ): Promise<ChatMessageItem[] | null> {
    const op = direction === 'before' ? '<' : '>';
    const order = direction === 'before' ? 'DESC' : 'ASC';

    // anchor가 없으면 0행, anchor는 있고 결과가 없으면 m.* 가 NULL인 1행
    const rows: {
      id: string | null;
      displayId: string | null;
      content: string | null;
      createdAt: Date | null;
    }[] = await this.chatMessageRepository.query(
      `SELECT m.id, m."displayId", m.content, m."createdAt"
         FROM (SELECT "createdAt", id FROM chat_message WHERE id = $1) a
         LEFT JOIN LATERAL (
           SELECT id, "displayId", content, "createdAt"
             FROM chat_message
            WHERE ("createdAt", id) ${op} (a."createdAt", a.id)
            ORDER BY "createdAt" ${order}, id ${order}
            LIMIT $2
         ) m ON true
        ORDER BY m."createdAt" ${order}, m.id ${order}`,
      [anchorId, take],
    );

    if (rows.length === 0) {
      return null;
    }
    return rows
      .filter((r) => r.id !== null)
      .map((r) => ({
        id: r.id as string,
        displayId: r.displayId as string,
        content: r.content as string,
        createdAt: r.createdAt as Date,
      }));
  }

  // 기준 시각을 DB의 now()로 계산해 Node/Postgres 시간대 차이의 영향을 받지 않음
  async deleteOlderThanDays(days: number): Promise<number> {
    const result = await this.chatMessageRepository
      .createQueryBuilder()
      .delete()
      .from(ChatMessage)
      .where('"createdAt" < now() - make_interval(days => :days)', { days })
      .execute();
    return result.affected ?? 0;
  }

  // uid를 제외하고 클라이언트용 형태로 변환
  private toItem(message: ChatMessage): ChatMessageItem {
    return {
      id: message.id,
      displayId: message.displayId,
      content: message.content,
      createdAt: message.createdAt,
    };
  }

  private normalizeLimit(limit: unknown): number {
    return Math.min(
      Math.max(Number(limit) || ChatService.DEFAULT_HISTORY_LIMIT, 1),
      ChatService.MAX_HISTORY_LIMIT,
    );
  }

  private encodeCursor(id: string): string {
    return Buffer.from(id).toString('base64url');
  }

  private decodeCursor(cursor: unknown): string | null {
    if (typeof cursor !== 'string') {
      return null;
    }
    const id = Buffer.from(cursor, 'base64url').toString('utf-8');
    return UUID_PATTERN.test(id) ? id : null;
  }
}

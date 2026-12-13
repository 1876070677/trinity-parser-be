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
  async consumeRateLimit(uid: string): Promise<boolean> {
    const key = `chat:rl:${uid}`;
    const results = await this.redis
      .multi()
      .set(key, 0, 'EX', ChatService.RATE_LIMIT_WINDOW_SECONDS, 'NX')
      .incr(key)
      .exec();
    const count = Number(results?.[1]?.[1] ?? 0);
    return count <= ChatService.RATE_LIMIT_MAX;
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
  // 기준 시각을 JS Date로 왕복시키면 Postgres의 마이크로초가 잘려 같은 ms 안의 메시지를
  // 건너뛸 수 있으므로, 비교는 SQL 안에서 기준 행을 직접 참조해 수행
  async getHistory(
    dto: ChatHistoryRequest,
  ): Promise<ChatHistoryResponse | null> {
    const limit = this.normalizeLimit(dto.limit);

    const queryBuilder = this.chatMessageRepository
      .createQueryBuilder('msg')
      .orderBy('msg.createdAt', 'DESC')
      .addOrderBy('msg.id', 'DESC')
      .take(limit + 1);

    if (dto.cursor) {
      const anchorId = this.decodeCursor(dto.cursor);
      if (!anchorId || !(await this.exists(anchorId))) {
        return null;
      }
      queryBuilder.where(
        '(msg.createdAt, msg.id) < (SELECT a."createdAt", a.id FROM chat_message a WHERE a.id = :anchorId)',
        { anchorId },
      );
    }

    const messages = await queryBuilder.getMany();
    const hasNextPage = messages.length > limit;
    if (hasNextPage) {
      messages.pop();
    }

    const nextCursor =
      hasNextPage && messages.length > 0
        ? this.encodeCursor(messages[messages.length - 1].id)
        : null;

    return {
      data: messages.map((m) => this.toItem(m)),
      meta: { hasNextPage, nextCursor },
    };
  }

  // afterId 메시지 이후에 작성된 메시지를 오래된 순으로 조회 (재연결 시 빈 구간 채우기)
  // 기준 메시지가 없으면(정리됨, 잘못된 id) null
  async getSince(dto: ChatSinceRequest): Promise<ChatSinceResponse | null> {
    const afterId = dto.afterId;
    if (
      !afterId ||
      !UUID_PATTERN.test(afterId) ||
      !(await this.exists(afterId))
    ) {
      return null;
    }
    const limit = this.normalizeLimit(dto.limit);

    const messages = await this.chatMessageRepository
      .createQueryBuilder('msg')
      .where(
        '(msg.createdAt, msg.id) > (SELECT a."createdAt", a.id FROM chat_message a WHERE a.id = :afterId)',
        { afterId },
      )
      .orderBy('msg.createdAt', 'ASC')
      .addOrderBy('msg.id', 'ASC')
      .take(limit + 1)
      .getMany();

    const hasMore = messages.length > limit;
    if (hasMore) {
      messages.pop();
    }

    return {
      data: messages.map((m) => this.toItem(m)),
      meta: { hasMore },
    };
  }

  async deleteOlderThan(cutoff: Date): Promise<number> {
    const result = await this.chatMessageRepository
      .createQueryBuilder()
      .delete()
      .from(ChatMessage)
      .where('"createdAt" < :cutoff', { cutoff })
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

  private exists(id: string): Promise<boolean> {
    return this.chatMessageRepository.exists({ where: { id } });
  }

  private encodeCursor(id: string): string {
    return Buffer.from(id).toString('base64url');
  }

  private decodeCursor(cursor: string): string | null {
    const id = Buffer.from(cursor, 'base64url').toString('utf-8');
    return UUID_PATTERN.test(id) ? id : null;
  }
}

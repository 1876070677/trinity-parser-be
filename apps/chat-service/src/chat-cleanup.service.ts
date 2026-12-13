import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ChatService } from './chat.service';

// 보관 기간이 지난 채팅 메시지를 매일 새벽 정리
// 인스턴스가 여러 개여도 같은 조건의 DELETE라 중복 실행돼도 결과는 동일
@Injectable()
export class ChatCleanupService {
  private readonly logger = new Logger(ChatCleanupService.name);
  private readonly retentionDays = parseInt(
    process.env.CHAT_RETENTION_DAYS ?? '7',
    10,
  );

  constructor(private readonly chatService: ChatService) {}

  @Cron('0 0 4 * * *', { timeZone: 'Asia/Seoul' })
  async cleanup(): Promise<void> {
    const cutoff = new Date(
      Date.now() - this.retentionDays * 24 * 60 * 60 * 1000,
    );
    try {
      const deleted = await this.chatService.deleteOlderThan(cutoff);
      this.logger.log(
        `채팅 메시지 정리: ${deleted}건 삭제 (기준: ${cutoff.toISOString()}, 보관 ${this.retentionDays}일)`,
      );
    } catch (error) {
      this.logger.error('채팅 메시지 정리 실패', error);
    }
  }
}

import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@libs/auth';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatCleanupService } from './chat-cleanup.service';
import { ChatMessage } from './entities/chat-message.entity';
import { redisProvider } from './redis.provider';

@Module({
  imports: [
    AuthModule,
    ScheduleModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'localhost',
      port: parseInt(process.env.DB_PORT ?? '5432', 10),
      username: process.env.DB_USERNAME ?? 'postgres',
      password: process.env.DB_PASSWORD ?? 'postgres',
      database: process.env.DB_NAME ?? 'trinity',
      entities: [ChatMessage],
      synchronize: true,
    }),
    TypeOrmModule.forFeature([ChatMessage]),
  ],
  providers: [ChatGateway, ChatService, ChatCleanupService, redisProvider],
})
export class ChatServiceModule {}

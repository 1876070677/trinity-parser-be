import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { ServerOptions } from 'socket.io';
import { createRedisClient } from '../redis.provider';

// 인스턴스가 여러 개여도 같은 방에 메시지가 전달되도록 Redis pub/sub로 브로드캐스트
export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor: ReturnType<typeof createAdapter>;

  constructor(app: INestApplicationContext) {
    super(app);
  }

  connectToRedis(): void {
    const pubClient = createRedisClient();
    const subClient = pubClient.duplicate();
    this.adapterConstructor = createAdapter(pubClient, subClient);
  }

  createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, {
      ...options,
      cors: {
        origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
        credentials: true,
      },
      // 메시지 최대 500자이므로 큰 페이로드 차단
      maxHttpBufferSize: 16 * 1024,
    }) as { adapter: (a: unknown) => void };
    server.adapter(this.adapterConstructor);
    return server;
  }
}

import { NestFactory } from '@nestjs/core';
import { ChatServiceModule } from './chat-service.module';
import { RedisIoAdapter } from './adapters/redis-io.adapter';

async function bootstrap() {
  const app = await NestFactory.create(ChatServiceModule);

  const redisIoAdapter = new RedisIoAdapter(app);
  redisIoAdapter.connectToRedis();
  app.useWebSocketAdapter(redisIoAdapter);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  console.log(`Chat Service is running on port ${port}`);
}
void bootstrap();

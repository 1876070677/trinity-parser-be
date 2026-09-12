import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { join } from 'path';
import { ApiGatewayModule } from './api-gateway.module';
import {
  CONTRIBUTOR_IMG_DIR,
  CONTRIBUTOR_IMG_URL_PREFIX,
} from './config/contributor-image.config';

async function bootstrap() {
  const app =
    await NestFactory.create<NestExpressApplication>(ApiGatewayModule);

  app.enableCors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    credentials: true,
  });

  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe());
  app.useStaticAssets(join(process.cwd(), 'apps', 'api-gateway', 'public'));
  app.useStaticAssets(CONTRIBUTOR_IMG_DIR, {
    prefix: CONTRIBUTOR_IMG_URL_PREFIX,
  });

  // API Gateway는 HTTP로 클라이언트 요청을 받습니다
  await app.listen(process.env.PORT ?? 3000);

  console.log('API Gateway is running on port 3000');
}
void bootstrap();

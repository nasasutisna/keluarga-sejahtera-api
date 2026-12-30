import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

/** Dipakai main.ts dan test agar perilakunya sama */
export function setup(app: INestApplication) {
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  (app as NestExpressApplication).useBodyParser('json', { limit: '2mb' });
  const origins = process.env.CORS_ORIGIN?.split(',').filter(Boolean);
  if (origins?.length) {
    app.enableCors({ origin: origins });
  }
}

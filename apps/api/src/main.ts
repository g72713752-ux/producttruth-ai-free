import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import { json } from 'express';
import { loadConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { AppModule } from './app.module';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';

async function bootstrap() {
  const config = loadConfig();
  const logger = createLogger({
    service: 'api',
    environment: config.APP_ENV,
    level: config.LOG_LEVEL,
  });

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  app.use(json({ limit: '1mb' }));
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new GlobalHttpExceptionFilter());
  app.enableCors({
    origin: config.API_CORS_ORIGINS.split(',').map((origin) => origin.trim()),
    credentials: true,
  });
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('EMPIRIC API')
    .setDescription('Production-grade product intelligence platform API')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addCookieAuth('pt_session')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/v1/docs', app, document);

  await app.listen(config.API_PORT, config.API_HOST);
  logger.info('ProductTruth API started', {
    port: config.API_PORT,
    persistenceMode: config.PERSISTENCE_MODE,
    queueMode: config.QUEUE_MODE,
  });
}

bootstrap().catch((error: unknown) => {
  console.error('Failed to start ProductTruth API:', error);
  process.exit(1);
});

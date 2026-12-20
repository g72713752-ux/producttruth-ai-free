import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../apps/api/src/app.module';
import { GlobalHttpExceptionFilter } from '../apps/api/src/common/http-exception.filter';
export async function createApi() {
  const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new GlobalHttpExceptionFilter());
  await app.init();
  return app.getHttpAdapter().getInstance();
}

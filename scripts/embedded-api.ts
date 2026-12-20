import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../apps/api/src/app.module';
import { GlobalHttpExceptionFilter } from '../apps/api/src/common/http-exception.filter';
export async function createApi() {
  // Local fixture mode uses only deterministic commands, never a remote model.
  if (
    (process.env.AI_PROVIDER ?? 'mock') === 'mock' &&
    (process.env.PERSISTENCE_MODE ?? 'local-memory') === 'local-memory' &&
    (process.env.SCRAPING_PROVIDER ?? 'fixture') === 'fixture'
  ) {
    process.env.AGENT_ENABLED ??= 'true';
    process.env.MEMORY_USER_PROFILE_ENABLED ??= 'true';
    process.env.MEMORY_WRITE_APPROVAL ??= 'false';
  }
  const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new GlobalHttpExceptionFilter());
  await app.init();
  return app.getHttpAdapter().getInstance();
}

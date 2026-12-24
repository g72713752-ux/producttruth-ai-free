import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../apps/api/src/app.module';
import { GlobalHttpExceptionFilter } from '../apps/api/src/common/http-exception.filter';
export async function createApi() {
  process.env.MEMORY_ENABLED ??= 'true';
  process.env.MEMORY_USER_PROFILE_ENABLED ??= 'true';
  if (process.env.DATABASE_URL) await import('./journal');
  if (
    process.env.NODE_ENV !== 'test' &&
    process.env.PERSISTENCE_MODE !== 'supabase' &&
    !process.env.SUPABASE_JWT_SECRET
  ) {
    const path = '.local-data/session.key';
    mkdirSync('.local-data', { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, randomBytes(48).toString('base64url'), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
    }
    const key = readFileSync(path, 'utf8');
    if (key.length < 60) throw new Error('Check local session key.');
    process.env.SUPABASE_JWT_SECRET = key;
  }
  const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new GlobalHttpExceptionFilter());
  await app.init();
  return app.getHttpAdapter().getInstance();
}

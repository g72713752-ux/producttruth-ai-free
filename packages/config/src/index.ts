import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

let envLoaded = false;

function loadDotEnvIfPresent(): void {
  if (envLoaded || process.env.NODE_ENV === 'test') {
    return;
  }
  envLoaded = true;

  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
      break;
    } catch {
      // ignore unreadable .env
    }
  }
}

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  PERSISTENCE_MODE: z.enum(['supabase', 'local-memory']).default('local-memory'),
  QUEUE_MODE: z.enum(['bullmq', 'in-memory']).default('in-memory'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  API_CORS_ORIGINS: z.string().default('http://localhost:3000'),
  PUBLIC_WEBHOOK_BASE_URL: z.string().url().default('http://localhost:4000'),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(4),
  WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(15000),
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(4100),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_PUBLISHABLE_KEY: z.string().optional().default(''),
  SUPABASE_SECRET_KEY: z.string().optional().default(''),
  SUPABASE_JWT_SECRET: z.string().optional().default(''),
  DATABASE_URL: z.string().optional().default(''),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  SCRAPING_PROVIDER: z.enum(['fixture', 'apify']).default('fixture'),
  APIFY_API_TOKEN: z.string().optional().default(''),
  APIFY_AMAZON_ACTOR_ID: z.string().optional().default(''),
  APIFY_FLIPKART_ACTOR_ID: z.string().optional().default(''),
  APIFY_WEBHOOK_SECRET: z.string().optional().default(''),
  APIFY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  APIFY_MAX_RUN_DURATION_MS: z.coerce.number().int().positive().default(600000),
  AI_PROVIDER: z.enum(['mock', 'openai', 'tokenrouter', 'gemini']).default('mock'),
  AI_MODEL: z.string().default('deepseek/deepseek-v4.1-flash-1017-free'),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().default('https://api.tokenrouter.com/v1'),
  GEMINI_API_KEY: z.string().optional().default(''),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
  CREDENTIALS_ENCRYPTION_KEY: z.string().optional().default(''),
  DAILY_GLOBAL_SCRAPE_BUDGET_USD: z.coerce.number().nonnegative().default(10),
  DEFAULT_FREE_REVIEWS_PER_PRODUCT: z.coerce.number().int().positive().default(20),
  DEFAULT_FREE_PRODUCTS_PER_DAY: z.coerce.number().int().positive().default(2),
  DEFAULT_FREE_CONCURRENT_JOBS: z.coerce.number().int().positive().default(1),
  DEFAULT_FREE_DAILY_REVIEWS: z.coerce.number().int().positive().default(40),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  SENTRY_DSN: z.string().optional().default(''),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env?: Record<string, string | undefined>): AppConfig {
  if (!env) {
    loadDotEnvIfPresent();
  }
  const source = env ?? process.env;
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid application configuration: ${issues}`);
  }
  return parsed.data;
}

export function hasLiveSupabaseConfig(config: AppConfig): boolean {
  return Boolean(
    config.SUPABASE_URL && config.SUPABASE_SECRET_KEY && config.SUPABASE_PUBLISHABLE_KEY,
  );
}

export function hasLiveApifyConfig(config: AppConfig): boolean {
  return Boolean(
    config.SCRAPING_PROVIDER === 'apify' &&
    config.APIFY_API_TOKEN &&
    (config.APIFY_AMAZON_ACTOR_ID || config.APIFY_FLIPKART_ACTOR_ID),
  );
}

export function hasLiveAIConfig(config: AppConfig): boolean {
  if (config.AI_PROVIDER === 'openai' || config.AI_PROVIDER === 'tokenrouter') {
    return Boolean(config.OPENAI_API_KEY);
  }
  if (config.AI_PROVIDER === 'gemini') {
    return Boolean(config.GEMINI_API_KEY);
  }
  return false;
}

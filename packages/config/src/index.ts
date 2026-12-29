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

const envBoolean = (defaultVal: boolean) =>
  z.preprocess((val) => {
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '')
        return false;
    }
    if (typeof val === 'boolean') return val;
    return defaultVal;
  }, z.boolean());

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
  SCRAPING_PROVIDER: z.enum(['fixture', 'browser', 'stagehand', 'apify']).default('fixture'),
  APIFY_ACTOR_SERVICE_URL: z.string().default(''),
  APIFY_FLIPKART_ACTOR_ID: z.string().default('MgqDrxBkXJGDF4P7I'),
  APIFY_AMAZON_ACTOR_ID: z.string().default('R8WeJwLuzLZ6g4Bkk'),
  APIFY_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  APIFY_RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(300000),
  APIFY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  APIFY_POLL_TIMEOUT_MS: z.coerce.number().int().positive().default(180000),
  APIFY_MAX_DURATION_MS: z.coerce.number().int().positive().default(240000),
  APIFY_MAX_REVIEWS_PER_PRODUCT: z.coerce.number().int().positive().default(100),
  APIFY_MAX_PAGES_PER_RUN: z.coerce.number().int().positive().default(20),
  APIFY_AMAZON_SORT: z.enum(['helpful', 'recent']).default('helpful'),
  APIFY_API_TOKEN: z.string().default(''),
  APIFY_TOKEN: z.string().default(''),
  APIFY_PROXY_URL: z.string().default(''),
  APIFY_FLIPKART_PROXY_URL: z.string().default(''),
  APIFY_AMAZON_PROXY_URL: z.string().default(''),
  BROWSER_ENABLED: envBoolean(false),
  BROWSER_PROVIDER: z
    .enum(['local', 'cdp', 'browserbase', 'browser-use', 'firecrawl', 'mock'])
    .default('local'),
  BROWSER_HEADLESS: envBoolean(true),
  BROWSER_MAX_CONCURRENCY: z.coerce.number().int().positive().default(1),
  BROWSER_START_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),
  BROWSER_PAGE_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),
  BROWSER_JOB_TIMEOUT_MS: z.coerce.number().int().positive().default(180000),
  BROWSER_INACTIVITY_TIMEOUT_S: z.coerce.number().int().positive().default(60),
  BROWSER_EXEC_TIMEOUT_S: z.coerce.number().int().positive().default(120),
  BROWSER_MAX_PAGES_PER_JOB: z.coerce.number().int().positive().default(25),
  BROWSER_MAX_REVIEWS_PER_PRODUCT: z.coerce.number().int().positive().default(200),
  BROWSER_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(3),
  BROWSER_MODEL_PROVIDER: z.string().default(''),
  BROWSER_MODEL_NAME: z.string().default(''),
  BROWSER_MODEL_API_KEY: z.string().default(''),
  BROWSER_MODEL_BASE_URL: z.string().default(''),
  BROWSER_CDP_URL: z.string().default(''),
  BROWSER_PROXY_URL: z.string().default(''),
  BROWSER_EXECUTABLE_PATH: z.string().default(''),
  BROWSER_USER_DATA_DIR: z.string().default(''),
  BROWSER_ALLOW_PERSISTENT_PROFILE: envBoolean(false),
  BROWSER_ALLOW_PRIVATE_URLS: envBoolean(false),
  BROWSER_DIALOG_POLICY: z
    .enum(['must_respond', 'auto_dismiss', 'auto_accept'])
    .default('must_respond'),
  BROWSER_DIALOG_SAFETY_TIMEOUT_S: z.coerce.number().int().positive().default(15),
  BROWSER_TEST_AMAZON_URL: z.string().default(''),
  BROWSER_TEST_FLIPKART_URL: z.string().default(''),
  BROWSER_USE_API_KEY: z.string().default(''),
  FIRECRAWL_API_KEY: z.string().default(''),
  FIRECRAWL_API_URL: z.string().default('https://api.firecrawl.dev'),
  STAGEHAND_ENABLED: envBoolean(true),
  STAGEHAND_BROWSER_PROVIDER: z.enum(['local', 'browserbase']).default('local'),
  STAGEHAND_HEADLESS: envBoolean(true),
  STAGEHAND_BROWSER_MAX_CONCURRENCY: z.coerce.number().int().positive().default(1),
  STAGEHAND_BROWSER_START_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),
  STAGEHAND_PAGE_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),
  STAGEHAND_JOB_TIMEOUT_MS: z.coerce.number().int().positive().default(180000),
  STAGEHAND_MAX_PAGES_PER_JOB: z.coerce.number().int().positive().default(10),
  STAGEHAND_MAX_REVIEWS_PER_PRODUCT: z.coerce.number().int().positive().default(100),
  STAGEHAND_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(3),
  STAGEHAND_MODEL_PROVIDER: z.string().optional().default(''),
  STAGEHAND_MODEL_NAME: z.string().optional().default(''),
  STAGEHAND_MODEL_API_KEY: z.string().optional().default(''),
  STAGEHAND_MODEL_BASE_URL: z.string().optional().default(''),
  BROWSERBASE_API_KEY: z.string().optional().default(''),
  BROWSERBASE_PROJECT_ID: z.string().optional().default(''),
  CHROME_EXECUTABLE_PATH: z.string().optional().default(''),
  RUN_LIVE_STAGEHAND_TESTS: envBoolean(false),
  STAGEHAND_TEST_AMAZON_URL: z.string().optional().default(''),
  STAGEHAND_TEST_FLIPKART_URL: z.string().optional().default(''),
  STAGEHAND_LIVE_TEST_REVIEW_LIMIT: z.coerce.number().int().positive().default(5),
  AI_PROVIDER: z.enum(['mock', 'openai', 'tokenrouter', 'gemini']).default('mock'),
  AI_MODEL: z.string().default('deepseek/deepseek-v4.1-flash-1017-free'),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().default('https://api.tokenrouter.com/v1'),
  GEMINI_API_KEY: z.string().optional().default(''),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_RETRY_BASE_DELAY_MS: z.coerce.number().int().min(50).max(30000).default(1000),
  AI_FALLBACK_PROVIDER: z.enum(['none', 'openai', 'tokenrouter', 'gemini']).default('none'),
  AI_FALLBACK_MODEL: z.string().optional().default(''),
  AI_FALLBACK_BASE_URL: z.string().optional().default(''),
  AI_FALLBACK_API_KEY: z.string().optional().default(''),
  MEM0_ENABLED: envBoolean(false),
  MEM0_MODE: z.enum(['oss', 'disabled']).default('oss'),
  MEM0_VECTOR_STORE: z.enum(['supabase', 'memory']).default('supabase'),
  MEM0_HISTORY_STORE: z.enum(['supabase', 'memory', 'none']).default('supabase'),
  MEM0_COLLECTION_NAME: z.string().default('memories'),
  MEM0_LLM_PROVIDER: z.enum(['tokenrouter', 'openai', 'gemini']).default('tokenrouter'),
  MEM0_LLM_MODEL: z.string().default('deepseek/deepseek-v4.1-flash-1017-free'),
  MEM0_LLM_BASE_URL: z.string().default('https://api.tokenrouter.com/v1'),
  MEM0_LLM_API_KEY: z.string().optional().default(''),
  MEM0_EMBEDDER_PROVIDER: z.enum(['fastembed', 'openai', 'gemini']).default('fastembed'),
  MEM0_EMBEDDER_MODEL: z.string().default('fast-bge-small-en-v1.5'),
  MEM0_EMBEDDER_BASE_URL: z.string().optional().default(''),
  MEM0_EMBEDDER_API_KEY: z.string().optional().default(''),
  MEM0_EMBEDDING_DIMS: z.coerce.number().int().positive().default(384),
  MEM0_SEARCH_LIMIT: z.coerce.number().int().min(1).max(20).default(5),
  MEM0_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  MEM0_WRITE_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(15000),
  MEM0_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  MEM0_CIRCUIT_BREAKER_THRESHOLD: z.coerce.number().int().min(1).max(20).default(3),
  MEM0_CIRCUIT_BREAKER_COOLDOWN_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
  MEM0_MEMORY_PROMOTION_ENABLED: envBoolean(false),
  MEM0_MIN_PROMOTION_CONFIDENCE: z.coerce.number().min(0.1).max(1).default(0.75),
  MEM0_MIN_SUCCESS_COUNT: z.coerce.number().int().min(1).max(20).default(2),
  MEM0_REQUIRE_VERIFICATION: envBoolean(true),
  MEMORY_ENABLED: envBoolean(false),
  MEMORY_USER_PROFILE_ENABLED: envBoolean(false),
  MEMORY_WRITE_APPROVAL: envBoolean(true),
  MEMORY_DATA_DIR: z.string().default(''),
  MEMORY_CHAR_LIMIT: z.coerce.number().int().positive().default(12000),
  MEMORY_USER_CHAR_LIMIT: z.coerce.number().int().positive().default(5000),
  AGENT_ENABLED: envBoolean(false),
  AGENT_MAX_ITERATIONS: z.coerce.number().int().positive().default(5),
  AGENT_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
  AGENT_TOOL_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  ASSISTANT_BROWSER_TOOLS_ENABLED: envBoolean(false),
  AGENT_REACH_ENABLED: envBoolean(true),
  AGENT_REACH_BIN: z.string().default(''),
  AGENT_REACH_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
  CREDENTIALS_ENCRYPTION_KEY: z.string().optional().default(''),
  DAILY_GLOBAL_SCRAPE_BUDGET_USD: z.coerce.number().nonnegative().default(10),
  DEFAULT_FREE_REVIEWS_PER_PRODUCT: z.coerce.number().int().positive().default(20),
  DEFAULT_FREE_PRODUCTS_PER_DAY: z.coerce.number().int().positive().default(2),
  DEFAULT_FREE_CONCURRENT_JOBS: z.coerce.number().int().positive().default(1),
  DEFAULT_FREE_DAILY_REVIEWS: z.coerce.number().int().positive().default(40),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  SENTRY_DSN: z.string().optional().default(''),
  HF_DATASET_REPO: z.string().trim().default(''),
  HF_WRITE_TOKEN: z.string().default(''),
  HF_READ_TOKEN: z.string().default(''),
  HF_REVIEW_CACHE_TTL_MS: z.coerce.number().int().positive().default(60000),
  HF_DATASET_LOCAL_DIR: z.string().trim().default(''),
  HF_PYTHON_BIN: z.string().trim().default('python3'),
  HF_UPLOAD_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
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
  if (config.SCRAPING_PROVIDER !== 'apify') {
    return false;
  }
  if (!config.APIFY_FLIPKART_ACTOR_ID.trim() || !config.APIFY_AMAZON_ACTOR_ID.trim()) {
    return false;
  }
  const rawUrl = config.APIFY_ACTOR_SERVICE_URL.trim();
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

export function hasLiveStagehandConfig(config: AppConfig): boolean {
  if (!config.STAGEHAND_ENABLED || config.SCRAPING_PROVIDER !== 'stagehand') {
    return false;
  }
  if (config.STAGEHAND_BROWSER_PROVIDER === 'browserbase') {
    return Boolean(config.BROWSERBASE_API_KEY && config.BROWSERBASE_PROJECT_ID);
  }
  return true;
}

export function hasLiveBrowserConfig(config: AppConfig): boolean {
  if (!config.BROWSER_ENABLED || config.SCRAPING_PROVIDER !== 'browser') {
    return false;
  }
  if (config.BROWSER_PROVIDER === 'browserbase') {
    return Boolean(config.BROWSERBASE_API_KEY && config.BROWSERBASE_PROJECT_ID);
  }
  if (config.BROWSER_PROVIDER === 'browser-use') {
    return Boolean(config.BROWSER_USE_API_KEY);
  }
  if (config.BROWSER_PROVIDER === 'firecrawl') {
    return Boolean(config.FIRECRAWL_API_KEY);
  }
  return true;
}

export function hasLiveScrapingConfig(config: AppConfig): boolean {
  return (
    hasLiveApifyConfig(config) || hasLiveStagehandConfig(config) || hasLiveBrowserConfig(config)
  );
}

export function hasLiveHfArchiveConfig(config: AppConfig): boolean {
  if (config.HF_DATASET_LOCAL_DIR) return true;
  return Boolean(config.HF_DATASET_REPO && config.HF_WRITE_TOKEN);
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

export function hasFallbackAIConfig(config: AppConfig): boolean {
  if (config.AI_FALLBACK_PROVIDER === 'openai' || config.AI_FALLBACK_PROVIDER === 'tokenrouter') {
    return Boolean(config.AI_FALLBACK_API_KEY || config.OPENAI_API_KEY);
  }
  if (config.AI_FALLBACK_PROVIDER === 'gemini') {
    return Boolean(config.AI_FALLBACK_API_KEY || config.GEMINI_API_KEY);
  }
  return false;
}

export function hasLiveMem0Config(config: AppConfig): boolean {
  if (!config.MEM0_ENABLED || config.MEM0_MODE === 'disabled') {
    return false;
  }
  const hasLlmKey =
    config.MEM0_LLM_PROVIDER === 'gemini'
      ? Boolean(config.MEM0_LLM_API_KEY || config.GEMINI_API_KEY)
      : Boolean(config.MEM0_LLM_API_KEY || config.OPENAI_API_KEY);
  if (!hasLlmKey) {
    return false;
  }
  if (config.MEM0_VECTOR_STORE === 'supabase' && !hasLiveSupabaseConfig(config)) {
    return false;
  }
  if (
    config.MEM0_EMBEDDER_PROVIDER === 'openai' &&
    !config.MEM0_EMBEDDER_API_KEY &&
    !config.OPENAI_API_KEY
  ) {
    return false;
  }
  if (
    config.MEM0_EMBEDDER_PROVIDER === 'gemini' &&
    !config.MEM0_EMBEDDER_API_KEY &&
    !config.GEMINI_API_KEY
  ) {
    return false;
  }
  return true;
}

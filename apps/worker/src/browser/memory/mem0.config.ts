import { hasLiveMem0Config, hasLiveSupabaseConfig, type AppConfig } from '@producttruth/config';

export interface Mem0RuntimeConfig {
  enabled: boolean;
  mode: 'oss' | 'disabled';
  isProduction: boolean;
  vectorStore: 'supabase' | 'memory';
  historyStore: 'supabase' | 'memory' | 'none';
  collectionName: string;
  llmProvider: 'tokenrouter' | 'openai' | 'gemini';
  llmModel: string;
  llmBaseUrl: string;
  llmApiKey: string;
  embedderProvider: 'fastembed' | 'openai' | 'gemini';
  embedderModel: string;
  embedderBaseUrl: string;
  embedderApiKey: string;
  embeddingDims: number;
  supabaseUrl: string;
  supabaseKey: string;
  searchLimit: number;
  searchTimeoutMs: number;
  writeTimeoutMs: number;
  maxRetries: number;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownMs: number;
  promotionEnabled: boolean;
  minPromotionConfidence: number;
  minSuccessCount: number;
  requireVerification: boolean;
}

export function buildMem0Config(config: AppConfig): Mem0RuntimeConfig {
  const isProduction = config.APP_ENV === 'production' || config.NODE_ENV === 'production';
  const llmApiKey =
    config.MEM0_LLM_API_KEY ||
    (config.MEM0_LLM_PROVIDER === 'gemini' ? config.GEMINI_API_KEY : config.OPENAI_API_KEY);
  const embedderApiKey =
    config.MEM0_EMBEDDER_API_KEY ||
    (config.MEM0_EMBEDDER_PROVIDER === 'gemini'
      ? config.GEMINI_API_KEY
      : config.MEM0_EMBEDDER_PROVIDER === 'openai'
        ? config.OPENAI_API_KEY
        : '');

  return {
    enabled: config.MEM0_ENABLED && config.MEM0_MODE !== 'disabled',
    mode: config.MEM0_ENABLED ? config.MEM0_MODE : 'disabled',
    isProduction,
    vectorStore: config.MEM0_VECTOR_STORE,
    historyStore: config.MEM0_HISTORY_STORE,
    collectionName: config.MEM0_COLLECTION_NAME,
    llmProvider: config.MEM0_LLM_PROVIDER,
    llmModel: config.MEM0_LLM_MODEL,
    llmBaseUrl: config.MEM0_LLM_BASE_URL.replace(/\/$/, ''),
    llmApiKey,
    embedderProvider: config.MEM0_EMBEDDER_PROVIDER,
    embedderModel: config.MEM0_EMBEDDER_MODEL,
    embedderBaseUrl: config.MEM0_EMBEDDER_BASE_URL.replace(/\/$/, ''),
    embedderApiKey,
    embeddingDims: config.MEM0_EMBEDDING_DIMS,
    supabaseUrl: config.SUPABASE_URL,
    supabaseKey: config.SUPABASE_SECRET_KEY,
    searchLimit: config.MEM0_SEARCH_LIMIT,
    searchTimeoutMs: config.MEM0_SEARCH_TIMEOUT_MS,
    writeTimeoutMs: config.MEM0_WRITE_TIMEOUT_MS,
    maxRetries: config.MEM0_MAX_RETRIES,
    circuitBreakerThreshold: config.MEM0_CIRCUIT_BREAKER_THRESHOLD,
    circuitBreakerCooldownMs: config.MEM0_CIRCUIT_BREAKER_COOLDOWN_MS,
    promotionEnabled: config.MEM0_MEMORY_PROMOTION_ENABLED,
    minPromotionConfidence: config.MEM0_MIN_PROMOTION_CONFIDENCE,
    minSuccessCount: config.MEM0_MIN_SUCCESS_COUNT,
    requireVerification: config.MEM0_REQUIRE_VERIFICATION,
  };
}

export function validateMem0RuntimeConfig(
  runtime: Mem0RuntimeConfig,
  appConfig: AppConfig,
): string[] {
  const issues: string[] = [];
  if (!runtime.enabled) {
    return issues;
  }
  if (!runtime.llmApiKey) {
    issues.push(
      `MEM0_LLM_PROVIDER=${runtime.llmProvider} requires MEM0_LLM_API_KEY or matching gateway key.`,
    );
  }
  if (runtime.vectorStore === 'supabase' && !hasLiveSupabaseConfig(appConfig)) {
    issues.push('MEM0_VECTOR_STORE=supabase requires live SUPABASE_URL and SUPABASE_SECRET_KEY.');
  }
  if (runtime.isProduction && runtime.vectorStore !== 'supabase') {
    issues.push(
      'Production mode refuses in-memory Mem0 vector store; use MEM0_VECTOR_STORE=supabase.',
    );
  }
  if (runtime.embedderProvider === 'openai' && !runtime.embedderApiKey) {
    issues.push('MEM0_EMBEDDER_PROVIDER=openai requires an explicit embedding API key.');
  }
  if (!hasLiveMem0Config(appConfig)) {
    issues.push('Mem0 configuration failed readiness check.');
  }
  return issues;
}

import type { AppConfig } from '@producttruth/config';

export interface StagehandRuntimeConfig {
  enabled: boolean;
  browserProvider: 'local' | 'browserbase';
  headless: boolean;
  maxConcurrency: number;
  browserStartTimeoutMs: number;
  pageTimeoutMs: number;
  jobTimeoutMs: number;
  maxPagesPerJob: number;
  maxReviewsPerProduct: number;
  maxRetries: number;
  modelProvider: string;
  modelName: string;
  modelApiKey: string;
  modelBaseUrl: string;
  browserbaseApiKey: string;
  browserbaseProjectId: string;
  chromeExecutablePath: string;
}

export function buildStagehandConfig(config: AppConfig): StagehandRuntimeConfig {
  return {
    enabled: config.STAGEHAND_ENABLED,
    browserProvider: config.STAGEHAND_BROWSER_PROVIDER,
    headless: config.STAGEHAND_HEADLESS,
    maxConcurrency: config.STAGEHAND_BROWSER_MAX_CONCURRENCY,
    browserStartTimeoutMs: config.STAGEHAND_BROWSER_START_TIMEOUT_MS,
    pageTimeoutMs: config.STAGEHAND_PAGE_TIMEOUT_MS,
    jobTimeoutMs: config.STAGEHAND_JOB_TIMEOUT_MS,
    maxPagesPerJob: config.STAGEHAND_MAX_PAGES_PER_JOB,
    maxReviewsPerProduct: config.STAGEHAND_MAX_REVIEWS_PER_PRODUCT,
    maxRetries: config.STAGEHAND_MAX_RETRIES,
    modelProvider: config.STAGEHAND_MODEL_PROVIDER,
    modelName: config.STAGEHAND_MODEL_NAME,
    modelApiKey: config.STAGEHAND_MODEL_API_KEY,
    modelBaseUrl: config.STAGEHAND_MODEL_BASE_URL,
    browserbaseApiKey: config.BROWSERBASE_API_KEY,
    browserbaseProjectId: config.BROWSERBASE_PROJECT_ID,
    chromeExecutablePath: config.CHROME_EXECUTABLE_PATH || config.BROWSER_EXECUTABLE_PATH,
  };
}

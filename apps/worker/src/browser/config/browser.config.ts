import type { AppConfig } from '@producttruth/config';
import {
  resolveChromiumExecutablePath,
  type BrowserProviderKind,
  type BrowserRuntimeSettings,
  type DialogPolicy,
} from '@producttruth/hermes-browser';

export interface WorkerBrowserConfig {
  enabled: boolean;
  browserProvider: BrowserProviderKind;
  headless: boolean;
  maxConcurrency: number;
  browserStartTimeoutMs: number;
  pageTimeoutMs: number;
  jobTimeoutMs: number;
  inactivityTimeoutS: number;
  execTimeoutS: number;
  maxPagesPerJob: number;
  maxReviewsPerProduct: number;
  maxRetries: number;
  modelProvider: string;
  modelName: string;
  modelApiKey: string;
  modelBaseUrl: string;
  cdpUrl: string;
  proxyUrl: string;
  chromeExecutablePath: string;
  userDataDir: string;
  allowPersistentProfile: boolean;
  allowPrivateUrls: boolean;
  dialogPolicy: DialogPolicy;
  dialogSafetyTimeoutS: number;
  browserbaseApiKey: string;
  browserbaseProjectId: string;
  browserUseApiKey: string;
  firecrawlApiKey: string;
  firecrawlApiUrl: string;
}

export function resolveLocalChromeExecutable(configuredPath?: string): string | undefined {
  try {
    return resolveChromiumExecutablePath(configuredPath);
  } catch (err) {
    if (configuredPath && configuredPath.trim().length > 0) {
      throw err;
    }
    return undefined;
  }
}

export function buildWorkerBrowserConfig(config: AppConfig): WorkerBrowserConfig {
  return {
    enabled: config.BROWSER_ENABLED,
    browserProvider: config.BROWSER_PROVIDER,
    headless: config.BROWSER_HEADLESS,
    maxConcurrency: config.BROWSER_MAX_CONCURRENCY,
    browserStartTimeoutMs: config.BROWSER_START_TIMEOUT_MS,
    pageTimeoutMs: config.BROWSER_PAGE_TIMEOUT_MS,
    jobTimeoutMs: config.BROWSER_JOB_TIMEOUT_MS,
    inactivityTimeoutS: config.BROWSER_INACTIVITY_TIMEOUT_S,
    execTimeoutS: config.BROWSER_EXEC_TIMEOUT_S,
    maxPagesPerJob: config.BROWSER_MAX_PAGES_PER_JOB,
    maxReviewsPerProduct: config.BROWSER_MAX_REVIEWS_PER_PRODUCT,
    maxRetries: config.BROWSER_MAX_RETRIES,
    modelProvider: config.BROWSER_MODEL_PROVIDER,
    modelName: config.BROWSER_MODEL_NAME,
    modelApiKey: config.BROWSER_MODEL_API_KEY,
    modelBaseUrl: config.BROWSER_MODEL_BASE_URL,
    cdpUrl: config.BROWSER_CDP_URL,
    proxyUrl: config.BROWSER_PROXY_URL,
    chromeExecutablePath: config.BROWSER_EXECUTABLE_PATH || config.CHROME_EXECUTABLE_PATH,
    userDataDir: config.BROWSER_USER_DATA_DIR,
    allowPersistentProfile: config.BROWSER_ALLOW_PERSISTENT_PROFILE,
    allowPrivateUrls: config.BROWSER_ALLOW_PRIVATE_URLS,
    dialogPolicy: config.BROWSER_DIALOG_POLICY,
    dialogSafetyTimeoutS: config.BROWSER_DIALOG_SAFETY_TIMEOUT_S,
    browserbaseApiKey: config.BROWSERBASE_API_KEY,
    browserbaseProjectId: config.BROWSERBASE_PROJECT_ID,
    browserUseApiKey: config.BROWSER_USE_API_KEY,
    firecrawlApiKey: config.FIRECRAWL_API_KEY,
    firecrawlApiUrl: config.FIRECRAWL_API_URL,
  };
}

export function toHermesBrowserSettings(
  cfg: WorkerBrowserConfig,
  dataDir?: string,
): BrowserRuntimeSettings {
  return {
    enabled: cfg.enabled,
    provider: cfg.browserProvider,
    headless: cfg.headless,
    maxConcurrency: cfg.maxConcurrency,
    startTimeoutMs: cfg.browserStartTimeoutMs,
    pageTimeoutMs: cfg.pageTimeoutMs,
    jobTimeoutMs: cfg.jobTimeoutMs,
    inactivityTimeoutS: cfg.inactivityTimeoutS,
    execTimeoutS: cfg.execTimeoutS,
    executablePath: cfg.chromeExecutablePath || undefined,
    userDataDir: cfg.userDataDir || undefined,
    allowPersistentProfile: cfg.allowPersistentProfile,
    cdpUrl: cfg.cdpUrl || undefined,
    proxyUrl: cfg.proxyUrl || undefined,
    allowPrivateUrls: cfg.allowPrivateUrls,
    dialogPolicy: cfg.dialogPolicy,
    dialogSafetyTimeoutS: cfg.dialogSafetyTimeoutS,
    browserbaseApiKey: cfg.browserbaseApiKey || undefined,
    browserbaseProjectId: cfg.browserbaseProjectId || undefined,
    browserUseApiKey: cfg.browserUseApiKey || undefined,
    firecrawlApiKey: cfg.firecrawlApiKey || undefined,
    firecrawlApiUrl: cfg.firecrawlApiUrl || undefined,
    dataDir,
  };
}

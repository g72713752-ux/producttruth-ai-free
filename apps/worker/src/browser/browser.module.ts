import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { createBrowserLogger } from './observability/browser.logger.js';
import { buildWorkerBrowserConfig, type WorkerBrowserConfig } from './config/browser.config.js';
import { BrowserHealthManager } from './lifecycle/browser-health.manager.js';
import { BrowserResourceManager } from './lifecycle/browser-resource.manager.js';
import { BrowserSessionManager } from './lifecycle/browser-session.manager.js';
import { Mem0ScrapingService } from './memory/mem0.service.js';
import type { RawMem0Client } from './memory/mem0.types.js';
import { HermesBrowserScrapingProvider } from './providers/hermes-browser.provider.js';

export interface WorkerBrowserModuleContext {
  config: WorkerBrowserConfig;
  resourceManager: BrowserResourceManager;
  sessionManager: BrowserSessionManager;
  mem0Service: Mem0ScrapingService;
  provider: HermesBrowserScrapingProvider;
  getHealth: () => ReturnType<typeof BrowserHealthManager.check>;
}

export function createWorkerBrowserModule(
  appConfig: AppConfig,
  options: {
    allowedFixtureOrigin?: string;
    supabase?: SupabaseClient<Database> | null;
    customMem0Client?: RawMem0Client;
  } = {},
): WorkerBrowserModuleContext {
  const config = buildWorkerBrowserConfig(appConfig);
  const logger = createBrowserLogger(appConfig.LOG_LEVEL);
  const resourceManager = new BrowserResourceManager({
    maxActiveBrowsers: config.maxConcurrency,
    maxPagesPerJob: config.maxPagesPerJob,
    maxJobDurationMs: config.jobTimeoutMs,
  });
  const sessionManager = new BrowserSessionManager(config, resourceManager, logger);
  const mem0Service = new Mem0ScrapingService({
    appConfig,
    logger,
    supabase: options.supabase,
    customClient: options.customMem0Client,
  });
  const provider = new HermesBrowserScrapingProvider(
    config,
    resourceManager,
    sessionManager,
    logger,
    options.allowedFixtureOrigin,
    mem0Service,
  );

  return {
    config,
    resourceManager,
    sessionManager,
    mem0Service,
    provider,
    getHealth: () => BrowserHealthManager.check(config, resourceManager),
  };
}

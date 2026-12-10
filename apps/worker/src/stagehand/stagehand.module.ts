import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { createBrowserLogger } from './observability/browser.logger.js';
import { buildStagehandConfig, type StagehandRuntimeConfig } from './config/stagehand.config.js';
import { BrowserHealthManager } from './lifecycle/browser-health.manager.js';
import { BrowserResourceManager } from './lifecycle/browser-resource.manager.js';
import { BrowserSessionManager } from './lifecycle/browser-session.manager.js';
import { Mem0ScrapingService } from './memory/mem0.service.js';
import type { RawMem0Client } from './memory/mem0.types.js';
import { StagehandBrowserScrapingProvider } from './providers/stagehand-browser.provider.js';

export interface StagehandModuleContext {
  config: StagehandRuntimeConfig;
  resourceManager: BrowserResourceManager;
  sessionManager: BrowserSessionManager;
  mem0Service: Mem0ScrapingService;
  provider: StagehandBrowserScrapingProvider;
  getHealth: () => ReturnType<typeof BrowserHealthManager.check>;
}

export function createStagehandModule(
  appConfig: AppConfig,
  options: {
    allowedFixtureOrigin?: string;
    supabase?: SupabaseClient<Database> | null;
    customMem0Client?: RawMem0Client;
  } = {},
): StagehandModuleContext {
  const config = buildStagehandConfig(appConfig);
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
  const provider = new StagehandBrowserScrapingProvider(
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

import type { AppConfig } from '@producttruth/config';
import { createBrowserLogger } from './observability/browser.logger.js';
import { buildStagehandConfig, type StagehandRuntimeConfig } from './config/stagehand.config.js';
import { BrowserHealthManager } from './lifecycle/browser-health.manager.js';
import { BrowserResourceManager } from './lifecycle/browser-resource.manager.js';
import { BrowserSessionManager } from './lifecycle/browser-session.manager.js';
import { StagehandBrowserScrapingProvider } from './providers/stagehand-browser.provider.js';

export interface StagehandModuleContext {
  config: StagehandRuntimeConfig;
  resourceManager: BrowserResourceManager;
  sessionManager: BrowserSessionManager;
  provider: StagehandBrowserScrapingProvider;
  getHealth: () => ReturnType<typeof BrowserHealthManager.check>;
}

export function createStagehandModule(
  appConfig: AppConfig,
  options: { allowedFixtureOrigin?: string } = {},
): StagehandModuleContext {
  const config = buildStagehandConfig(appConfig);
  const logger = createBrowserLogger(appConfig.LOG_LEVEL);
  const resourceManager = new BrowserResourceManager({
    maxActiveBrowsers: config.maxConcurrency,
    maxPagesPerJob: config.maxPagesPerJob,
    maxJobDurationMs: config.jobTimeoutMs,
  });
  const sessionManager = new BrowserSessionManager(config, resourceManager, logger);
  const provider = new StagehandBrowserScrapingProvider(
    config,
    resourceManager,
    sessionManager,
    logger,
    options.allowedFixtureOrigin,
  );

  return {
    config,
    resourceManager,
    sessionManager,
    provider,
    getHealth: () => BrowserHealthManager.check(config, resourceManager),
  };
}

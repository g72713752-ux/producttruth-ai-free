import { resolveLocalChromeExecutable } from '../config/browser.config.js';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';
import type { BrowserResourceManager } from './browser-resource.manager.js';

export interface BrowserHealthStatus {
  healthy: boolean;
  stagehandEnabled: boolean;
  browserProvider: 'local' | 'browserbase';
  chromeExecutableFound: boolean;
  chromeExecutablePath?: string;
  browserbaseConfigured: boolean;
  stagehandModelConfigured: boolean;
  activeBrowsers: number;
  maxConcurrency: number;
  memory: { rssMb: number; heapUsedMb: number };
  message: string;
  checkedAt: string;
}

export class BrowserHealthManager {
  static check(
    config: StagehandRuntimeConfig,
    resourceManager: BrowserResourceManager,
  ): BrowserHealthStatus {
    let chromePath: string | undefined;
    let chromeResolutionError: string | undefined;
    try {
      chromePath = resolveLocalChromeExecutable(config.chromeExecutablePath);
    } catch (err) {
      chromeResolutionError = err instanceof Error ? err.message : String(err);
    }
    const chromeFound = Boolean(chromePath);
    const browserbaseConfigured = Boolean(config.browserbaseApiKey);
    const modelConfigured = Boolean(config.modelName && config.modelApiKey);

    const healthy =
      !config.enabled || (config.browserProvider === 'local' ? chromeFound : browserbaseConfigured);

    const message = !config.enabled
      ? 'Stagehand browser scraping disabled by configuration'
      : config.browserProvider === 'local'
        ? chromeFound
          ? 'Stagehand local Chromium executable ready'
          : (chromeResolutionError ??
            'No local Chrome/Chromium/Edge executable found; set CHROME_EXECUTABLE_PATH')
        : browserbaseConfigured
          ? 'Stagehand Browserbase cloud browser configured'
          : 'BROWSERBASE_API_KEY missing for Browserbase mode';

    return {
      healthy,
      stagehandEnabled: config.enabled,
      browserProvider: config.browserProvider,
      chromeExecutableFound: chromeFound,
      ...(chromePath ? { chromeExecutablePath: chromePath } : {}),
      browserbaseConfigured,
      stagehandModelConfigured: modelConfigured,
      activeBrowsers: resourceManager.activeCount,
      maxConcurrency: resourceManager.maxConcurrency,
      memory: resourceManager.getMemorySnapshotMb(),
      message,
      checkedAt: new Date().toISOString(),
    };
  }
}

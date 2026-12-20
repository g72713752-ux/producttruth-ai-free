import {
  resolveLocalChromeExecutable,
  type WorkerBrowserConfig,
} from '../config/browser.config.js';
import type { BrowserResourceManager } from './browser-resource.manager.js';

export interface BrowserHealthStatus {
  healthy: boolean;
  browserEnabled: boolean;
  browserProvider: WorkerBrowserConfig['browserProvider'];
  chromeExecutableFound: boolean;
  chromeExecutablePath?: string;
  providerConfigured: boolean;
  modelConfigured: boolean;
  activeBrowsers: number;
  maxConcurrency: number;
  memory: { rssMb: number; heapUsedMb: number };
  message: string;
  checkedAt: string;
}

export class BrowserHealthManager {
  static check(
    config: WorkerBrowserConfig,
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
    const modelConfigured = Boolean(config.modelName && config.modelApiKey);

    let providerConfigured = true;
    if (config.browserProvider === 'browserbase') {
      providerConfigured = Boolean(config.browserbaseApiKey);
    } else if (config.browserProvider === 'browser-use') {
      providerConfigured = Boolean(config.browserUseApiKey);
    } else if (config.browserProvider === 'firecrawl') {
      providerConfigured = Boolean(config.firecrawlApiKey);
    } else if (config.browserProvider === 'cdp') {
      providerConfigured = Boolean(config.cdpUrl);
    } else if (config.browserProvider === 'local') {
      providerConfigured = chromeFound;
    }

    const healthy = !config.enabled || providerConfigured;

    const message = !config.enabled
      ? 'Hermes browser automation disabled by configuration'
      : config.browserProvider === 'local'
        ? chromeFound
          ? 'Hermes local Chromium executable ready'
          : (chromeResolutionError ??
            'No local Chromium/Chrome executable found; set BROWSER_EXECUTABLE_PATH')
        : providerConfigured
          ? `Hermes browser provider "${config.browserProvider}" configured`
          : `Provider "${config.browserProvider}" missing required credentials/URL`;

    return {
      healthy,
      browserEnabled: config.enabled,
      browserProvider: config.browserProvider,
      chromeExecutableFound: chromeFound,
      ...(chromePath ? { chromeExecutablePath: chromePath } : {}),
      providerConfigured,
      modelConfigured,
      activeBrowsers: resourceManager.activeCount,
      maxConcurrency: resourceManager.maxConcurrency,
      memory: resourceManager.getMemorySnapshotMb(),
      message,
      checkedAt: new Date().toISOString(),
    };
  }
}

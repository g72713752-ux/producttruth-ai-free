import type { WorkerBrowserConfig } from '../config/browser.config.js';
import { BrowserHealthManager } from '../lifecycle/browser-health.manager.js';
import { BrowserResourceManager } from '../lifecycle/browser-resource.manager.js';

export class BrowserbaseProvider {
  readonly providerName = 'browserbase' as const;

  checkHealth(config: WorkerBrowserConfig, resourceManager: BrowserResourceManager) {
    return BrowserHealthManager.check(
      { ...config, browserProvider: 'browserbase' },
      resourceManager,
    );
  }
}

import type { StagehandBrowser } from '@browserbasehq/stagehand';
import { buildLocalBrowserLaunchOptions } from '../config/browser.config.js';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';

export class BrowserFactory {
  static async createBrowser(config: StagehandRuntimeConfig): Promise<StagehandBrowser> {
    const { browserbase, localBrowser } = await import('@browserbasehq/stagehand');
    if (config.browserProvider === 'browserbase') {
      if (!config.browserbaseApiKey) {
        throw new Error(
          'BROWSERBASE_API_KEY is required when STAGEHAND_BROWSER_PROVIDER=browserbase.',
        );
      }
      // Do not silently fall back to local browser if Browserbase is selected
      return browserbase.launch({
        apiKey: config.browserbaseApiKey,
        ...(config.browserbaseProjectId ? { projectId: config.browserbaseProjectId } : {}),
        keepAlive: false,
      });
    }

    const launchOptions = buildLocalBrowserLaunchOptions(config);
    return localBrowser.launch(launchOptions);
  }
}

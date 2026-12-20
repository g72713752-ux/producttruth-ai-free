import { loadConfig } from '@producttruth/config';
import { describe, expect, it, vi } from 'vitest';
import { buildWorkerBrowserConfig } from '../config/browser.config.js';
import { BrowserResourceManager } from '../lifecycle/browser-resource.manager.js';
import { BrowserSessionManager } from '../lifecycle/browser-session.manager.js';
import { createBrowserLogger } from '../observability/browser.logger.js';
import { BrowserbaseProvider } from '../providers/browserbase.provider.js';

describe('Hermes cloud browser provider guardrails & lifecycle', () => {
  it('refuses silent local Chromium fallback when BROWSERBASE_API_KEY is missing', async () => {
    const appConfig = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      SCRAPING_PROVIDER: 'browser',
      BROWSER_ENABLED: 'true',
      BROWSER_PROVIDER: 'browserbase',
      BROWSERBASE_API_KEY: '',
      BROWSERBASE_PROJECT_ID: '',
    });
    const runtimeConfig = buildWorkerBrowserConfig(appConfig);
    const resourceManager = new BrowserResourceManager({
      maxActiveBrowsers: 1,
      maxPagesPerJob: 5,
      maxJobDurationMs: 30000,
    });

    const bbProvider = new BrowserbaseProvider();
    const health = bbProvider.checkHealth(runtimeConfig, resourceManager);
    expect(health.healthy).toBe(false);
    expect(health.message).toMatch(/browserbase/i);

    const logger = createBrowserLogger('silent');
    const sessionManager = new BrowserSessionManager(runtimeConfig, resourceManager, logger);
    await expect(
      sessionManager.startSession({
        scrapingJobId: 'job-bb-missing-key',
      }),
    ).rejects.toThrow(/not configured or missing credentials|BROWSERBASE_API_KEY/i);
    expect(resourceManager.activeCount).toBe(0);
  });

  it('releases BrowserSessionManager slot cleanly if cloud browser initialization fails', async () => {
    const appConfig = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      SCRAPING_PROVIDER: 'browser',
      BROWSER_ENABLED: 'true',
      BROWSER_PROVIDER: 'browserbase',
      BROWSERBASE_API_KEY: 'bb_live_dummy_invalid',
      BROWSERBASE_PROJECT_ID: 'proj_dummy',
    });
    const runtimeConfig = buildWorkerBrowserConfig(appConfig);
    const logger = createBrowserLogger('silent');
    const resourceManager = new BrowserResourceManager({
      maxActiveBrowsers: 1,
      maxPagesPerJob: 5,
      maxJobDurationMs: 10000,
    });
    const sessionManager = new BrowserSessionManager(runtimeConfig, resourceManager, logger);

    const spy = vi
      .spyOn(sessionManager.browserManager, 'getOrCreateSession')
      .mockRejectedValueOnce(new Error('Browserbase API unauthorized'));

    await expect(
      sessionManager.startSession({
        scrapingJobId: 'job-bb-fail',
      }),
    ).rejects.toThrow(/Browserbase API unauthorized/i);

    spy.mockRestore();
    expect(resourceManager.activeCount).toBe(0);
    expect(sessionManager.listActiveMetadata()).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';
import {
  hasLiveAIConfig,
  hasLiveBrowserConfig,
  hasLiveStagehandConfig,
  hasLiveSupabaseConfig,
  loadConfig,
} from './index.js';

describe('loadConfig', () => {
  it('loads safe local defaults without external secrets', () => {
    const config = loadConfig({});
    expect(config.PERSISTENCE_MODE).toBe('local-memory');
    expect(config.QUEUE_MODE).toBe('in-memory');
    expect(config.SCRAPING_PROVIDER).toBe('fixture');
    expect(config.AI_PROVIDER).toBe('mock');
    expect(config.STAGEHAND_BROWSER_PROVIDER).toBe('local');
    expect(hasLiveSupabaseConfig(config)).toBe(false);
    expect(hasLiveBrowserConfig(config)).toBe(false);
    expect(hasLiveStagehandConfig(config)).toBe(false);
    expect(hasLiveAIConfig(config)).toBe(false);
  });

  it('requires explicit browser enablement and provider credentials for live browser mode', () => {
    const disabled = loadConfig({
      SCRAPING_PROVIDER: 'browser',
      BROWSER_ENABLED: 'false',
    });
    expect(hasLiveBrowserConfig(disabled)).toBe(false);

    const local = loadConfig({
      SCRAPING_PROVIDER: 'browser',
      BROWSER_ENABLED: 'true',
      BROWSER_PROVIDER: 'local',
    });
    expect(hasLiveBrowserConfig(local)).toBe(true);

    const missingBrowserbaseCredentials = loadConfig({
      SCRAPING_PROVIDER: 'browser',
      BROWSER_ENABLED: 'true',
      BROWSER_PROVIDER: 'browserbase',
    });
    expect(hasLiveBrowserConfig(missingBrowserbaseCredentials)).toBe(false);
  });

  it('activates Stagehand local mode when SCRAPING_PROVIDER=stagehand', () => {
    const config = loadConfig({
      SCRAPING_PROVIDER: 'stagehand',
      STAGEHAND_BROWSER_PROVIDER: 'local',
    });
    expect(hasLiveStagehandConfig(config)).toBe(true);
  });

  it('requires BROWSERBASE_API_KEY when STAGEHAND_BROWSER_PROVIDER=browserbase', () => {
    const missing = loadConfig({
      SCRAPING_PROVIDER: 'stagehand',
      STAGEHAND_BROWSER_PROVIDER: 'browserbase',
    });
    expect(hasLiveStagehandConfig(missing)).toBe(false);
  });

  it('rejects invalid port numbers', () => {
    expect(() => loadConfig({ API_PORT: '-5' })).toThrow(/API_PORT/);
  });
});

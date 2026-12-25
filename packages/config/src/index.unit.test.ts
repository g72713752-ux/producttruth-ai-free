import { describe, expect, it } from 'vitest';
import {
  hasLiveAIConfig,
  hasLiveApifyConfig,
  hasLiveBrowserConfig,
  hasLiveScrapingConfig,
  hasLiveStagehandConfig,
  hasLiveHfArchiveConfig,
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
    expect(hasLiveApifyConfig(config)).toBe(false);
    expect(hasLiveScrapingConfig(config)).toBe(false);
    expect(hasLiveAIConfig(config)).toBe(false);
    expect(hasLiveHfArchiveConfig(config)).toBe(false);
    expect(config.APIFY_ACTOR_SERVICE_URL).toBe('');
    expect(config.APIFY_FLIPKART_ACTOR_ID).toBe('MgqDrxBkXJGDF4P7I');
    expect(config.APIFY_AMAZON_ACTOR_ID).toBe('R8WeJwLuzLZ6g4Bkk');
    expect(config.APIFY_AMAZON_SORT).toBe('helpful');
  });

  it('activates Apify local actor service mode only with a valid service URL and actor IDs', () => {
    const config = loadConfig({
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'http://127.0.0.1:8090',
    });
    expect(hasLiveApifyConfig(config)).toBe(true);
    expect(hasLiveScrapingConfig(config)).toBe(true);
    expect(hasLiveBrowserConfig(config)).toBe(false);
    expect(hasLiveStagehandConfig(config)).toBe(false);
    expect(config.APIFY_POLL_INTERVAL_MS).toBe(1000);
    expect(config.APIFY_MAX_REVIEWS_PER_PRODUCT).toBe(100);

    const missingUrl = loadConfig({ SCRAPING_PROVIDER: 'apify', APIFY_ACTOR_SERVICE_URL: '' });
    expect(hasLiveApifyConfig(missingUrl)).toBe(false);

    const malformedUrl = loadConfig({
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'not-a-url',
    });
    expect(hasLiveApifyConfig(malformedUrl)).toBe(false);

    const missingActor = loadConfig({
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'http://127.0.0.1:8090',
      APIFY_AMAZON_ACTOR_ID: '',
    });
    expect(hasLiveApifyConfig(missingActor)).toBe(false);

    const notSelected = loadConfig({
      SCRAPING_PROVIDER: 'fixture',
      APIFY_ACTOR_SERVICE_URL: 'http://127.0.0.1:8090',
    });
    expect(hasLiveApifyConfig(notSelected)).toBe(false);

    const customTimings = loadConfig({
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'http://127.0.0.1:8090',
      APIFY_POLL_INTERVAL_MS: '250',
      APIFY_POLL_TIMEOUT_MS: '5000',
      APIFY_MAX_DURATION_MS: '10000',
      APIFY_MAX_REVIEWS_PER_PRODUCT: '40',
      APIFY_AMAZON_SORT: 'recent',
      APIFY_API_TOKEN: 'local-token',
      APIFY_PROXY_URL: 'http://127.0.0.1:8888',
    });
    expect(customTimings.APIFY_POLL_INTERVAL_MS).toBe(250);
    expect(customTimings.APIFY_POLL_TIMEOUT_MS).toBe(5000);
    expect(customTimings.APIFY_MAX_DURATION_MS).toBe(10000);
    expect(customTimings.APIFY_MAX_REVIEWS_PER_PRODUCT).toBe(40);
    expect(customTimings.APIFY_AMAZON_SORT).toBe('recent');
    expect(customTimings.APIFY_API_TOKEN).toBe('local-token');
    expect(customTimings.APIFY_PROXY_URL).toBe('http://127.0.0.1:8888');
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

  it('requires a Hugging Face repo and write token (or local dir) for review archiving', () => {
    expect(loadConfig({}).HF_DATASET_REPO).toBe('');
    expect(hasLiveHfArchiveConfig(loadConfig({ HF_DATASET_REPO: 'owner/repo' }))).toBe(false);
    expect(
      hasLiveHfArchiveConfig(
        loadConfig({ HF_DATASET_REPO: 'owner/repo', HF_WRITE_TOKEN: 'hf_test' }),
      ),
    ).toBe(true);
    expect(hasLiveHfArchiveConfig(loadConfig({ HF_DATASET_LOCAL_DIR: '/tmp/hf' }))).toBe(true);
  });

  it('rejects invalid port numbers', () => {
    expect(() => loadConfig({ API_PORT: '-5' })).toThrow(/API_PORT/);
  });
});

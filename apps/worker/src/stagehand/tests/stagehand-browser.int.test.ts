import { loadConfig } from '@producttruth/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createStagehandModule,
  startFixtureHtmlServer,
  type FixtureServerHandle,
} from '../index.js';

function createTestAppConfig() {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: 'true',
    STAGEHAND_BROWSER_PROVIDER: 'local',
    STAGEHAND_HEADLESS: 'true',
    STAGEHAND_BROWSER_MAX_CONCURRENCY: '2',
    STAGEHAND_BROWSER_START_TIMEOUT_MS: '30000',
    STAGEHAND_PAGE_TIMEOUT_MS: '15000',
    STAGEHAND_JOB_TIMEOUT_MS: '60000',
    STAGEHAND_MAX_PAGES_PER_JOB: '5',
    STAGEHAND_MAX_REVIEWS_PER_PRODUCT: '20',
  });
}

describe('Stagehand local Chromium HTML fixture browser integration', () => {
  let fixtureServer: FixtureServerHandle;

  beforeAll(async () => {
    fixtureServer = await startFixtureHtmlServer();
  });

  afterAll(async () => {
    await fixtureServer?.close();
  });

  it(
    'extracts multi-page Amazon reviews with DOM selectors, checkpoints, evidence, and zero leaked browsers',
    { timeout: 60000 },
    async () => {
      const module = createStagehandModule(createTestAppConfig(), {
        allowedFixtureOrigin: fixtureServer.origin,
      });

      const run = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
        maxReviews: 10,
        idempotencyKey: 'int-amz-1',
      });

      expect(run.status).toBe('SUCCEEDED');
      expect(run.datasetId).toBeTruthy();
      const dataset = await module.provider.getDatasetItems(run.datasetId!);
      expect(dataset.totalCount).toBe(3);

      const first = dataset.items[0] as Record<string, unknown>;
      expect(first.productName).toContain('Sample Wireless ANC Headphones');
      expect(first.marketplace).toBe('amazon');
      expect(first.isSample).toBe(true);
      expect(first.extractionEvidence).toBeTruthy();

      const details = module.provider.getRunDetails(run.runId);
      expect(details?.checkpoints).toHaveLength(2);
      expect(details?.checkpoints[0]?.pageStatus).toBe('COMPLETED');
      expect(details?.metrics.pagesProcessed).toBe(2);
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );

  it(
    'extracts multi-page Flipkart reviews cleanly and shuts down browser resources',
    { timeout: 60000 },
    async () => {
      const module = createStagehandModule(createTestAppConfig(), {
        allowedFixtureOrigin: fixtureServer.origin,
      });

      const run = await module.provider.start({
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'MOBGTAGPTB3VS24W',
        canonicalUrl: `${fixtureServer.origin}/flipkart/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W`,
        maxReviews: 10,
        idempotencyKey: 'int-fk-1',
      });

      expect(run.status).toBe('SUCCEEDED');
      expect(run.datasetId).toBeTruthy();
      const dataset = await module.provider.getDatasetItems(run.datasetId!);
      expect(dataset.totalCount).toBe(3);
      expect((dataset.items[0] as Record<string, unknown>).productName).toContain(
        'Sample 5G Smartphone',
      );
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );

  it(
    'stops immediately and marks run BLOCKED/FAILED on CAPTCHA and cookie consent walls without leaking browser slots',
    { timeout: 60000 },
    async () => {
      const module = createStagehandModule(createTestAppConfig(), {
        allowedFixtureOrigin: fixtureServer.origin,
      });

      const captchaRun = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/blocked-captcha`,
        maxReviews: 10,
        idempotencyKey: 'int-captcha-1',
      });

      expect(captchaRun.status).toBe('FAILED');
      const captchaDetails = module.provider.getRunDetails(captchaRun.runId);
      expect(captchaDetails?.status).toBe('BLOCKED');
      expect(captchaDetails?.blockedReason).toMatch(/CAPTCHA|anti-bot/i);
      expect(module.resourceManager.activeCount).toBe(0);

      const consentRun = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/blocked-consent`,
        maxReviews: 10,
        idempotencyKey: 'int-consent-1',
      });

      expect(consentRun.status).toBe('FAILED');
      expect(module.provider.getRunDetails(consentRun.runId)?.status).toBe('BLOCKED');
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );

  it(
    'handles empty review pages honestly with zero synthetic reviews',
    { timeout: 60000 },
    async () => {
      const module = createStagehandModule(createTestAppConfig(), {
        allowedFixtureOrigin: fixtureServer.origin,
      });

      const run = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/empty`,
        maxReviews: 10,
        idempotencyKey: 'int-empty-1',
      });

      expect(run.status).toBe('SUCCEEDED');
      expect(run.datasetId).toBeTruthy();
      const dataset = await module.provider.getDatasetItems(run.datasetId!);
      expect(dataset.totalCount).toBe(0);
      expect(module.provider.getRunDetails(run.runId)?.checkpoints[0]?.pageStatus).toBe('EMPTY');
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );
});

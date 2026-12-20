import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '@producttruth/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createWorkerBrowserModule,
  startFixtureHtmlServer,
  type FixtureServerHandle,
} from '../index.js';

function createTestAppConfig() {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'browser',
    BROWSER_ENABLED: 'true',
    BROWSER_PROVIDER: 'local',
    BROWSER_HEADLESS: 'true',
    BROWSER_MAX_CONCURRENCY: '2',
    BROWSER_START_TIMEOUT_MS: '30000',
    BROWSER_PAGE_TIMEOUT_MS: '15000',
    BROWSER_JOB_TIMEOUT_MS: '60000',
    BROWSER_MAX_PAGES_PER_JOB: '5',
    BROWSER_MAX_REVIEWS_PER_PRODUCT: '20',
  });
}

describe('Hermes local Chromium HTML fixture browser integration', () => {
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
      const module = createWorkerBrowserModule(createTestAppConfig(), {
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
      const module = createWorkerBrowserModule(createTestAppConfig(), {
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
      const module = createWorkerBrowserModule(createTestAppConfig(), {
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
      const module = createWorkerBrowserModule(createTestAppConfig(), {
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

  it(
    'collects 200 reviews across 20 paginated pages using default BROWSER_MAX_PAGES_PER_JOB=25 and BROWSER_MAX_REVIEWS_PER_PRODUCT=200',
    { timeout: 180000 },
    async () => {
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/dp/B0PAGED200') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <html><head><title>Amazon.in: 200 Review Product</title></head><body>
              <span id="productTitle">200 Review Headphones</span>
              <a id="bylineInfo">SoundLab</a>
              <span id="acrCustomerReviewText">200 global ratings</span>
              <a data-hook="see-all-reviews-link-foot" href="/product-reviews/B0PAGED200?pageNumber=1">See all reviews</a>
            </body></html>
          `);
          return;
        }
        if (reqUrl.pathname === '/product-reviews/B0PAGED200') {
          const pageNum = Number(reqUrl.searchParams.get('pageNumber') ?? '1');
          const cards = Array.from({ length: 10 }, (_, idx) => {
            const num = (pageNum - 1) * 10 + idx + 1;
            return `
              <div id="R200-${num}" data-hook="review" class="a-section review">
                <i data-hook="review-star-rating"><span class="a-icon-alt">${(num % 5) + 1}.0 out of 5 stars</span></i>
                <a data-hook="review-title"><span>Review Title #${num}</span></a>
                <span data-hook="review-date">Reviewed in India on 15 November 2026</span>
                <span data-hook="avp-badge">Verified Purchase</span>
                <span data-hook="review-body"><span>Detailed verified buyer review number ${num} covering battery comfort and sound clarity.</span></span>
              </div>
            `;
          }).join('\n');
          const nextLink =
            pageNum < 20
              ? `<li class="a-last"><a href="/product-reviews/B0PAGED200?pageNumber=${pageNum + 1}">Next page</a></li>`
              : `<li class="a-disabled a-last">Next page</li>`;
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(
            `<html><head><title>Customer reviews</title></head><body>${cards}<ul class="a-pagination">${nextLink}</ul></body></html>`,
          );
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      });

      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        const cfg = loadConfig({
          NODE_ENV: 'test',
          SCRAPING_PROVIDER: 'browser',
          BROWSER_ENABLED: 'true',
          BROWSER_PROVIDER: 'local',
          BROWSER_HEADLESS: 'true',
        });
        expect(cfg.BROWSER_MAX_PAGES_PER_JOB).toBe(25);
        expect(cfg.BROWSER_MAX_REVIEWS_PER_PRODUCT).toBe(200);

        const module = createWorkerBrowserModule(cfg, { allowedFixtureOrigin: origin });
        const run = await module.provider.start({
          marketplace: 'amazon',
          countryCode: 'IN',
          productExternalId: 'B0PAGED200',
          canonicalUrl: `${origin}/dp/B0PAGED200`,
          maxReviews: 200,
          idempotencyKey: 'int-amz-200-pages',
        });

        expect(run.status).toBe('SUCCEEDED');
        const allItems: Record<string, unknown>[] = [];
        let cursor: string | undefined;
        do {
          const page = await module.provider.getDatasetItems(run.datasetId!, cursor);
          allItems.push(...page.items);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);

        expect(allItems).toHaveLength(200);
        expect(module.provider.getRunDetails(run.runId)?.checkpoints).toHaveLength(20);
        expect(module.resourceManager.activeCount).toBe(0);
      } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      }
    },
  );
});

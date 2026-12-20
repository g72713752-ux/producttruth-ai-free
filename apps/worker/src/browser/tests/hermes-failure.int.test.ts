import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '@producttruth/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createWorkerBrowserModule,
  startFixtureHtmlServer,
  type FixtureServerHandle,
} from '../index.js';

function createConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'browser',
    BROWSER_ENABLED: 'true',
    BROWSER_PROVIDER: 'local',
    BROWSER_HEADLESS: 'true',
    BROWSER_MAX_CONCURRENCY: '2',
    BROWSER_START_TIMEOUT_MS: '15000',
    BROWSER_PAGE_TIMEOUT_MS: '10000',
    BROWSER_JOB_TIMEOUT_MS: '30000',
    BROWSER_MAX_PAGES_PER_JOB: '5',
    BROWSER_MAX_REVIEWS_PER_PRODUCT: '20',
    ...overrides,
  });
}

describe('Hermes browser failure-injection & security integration', () => {
  let fixtureServer: FixtureServerHandle;
  let loopServer: http.Server;
  let loopOrigin = '';

  beforeAll(async () => {
    fixtureServer = await startFixtureHtmlServer();

    loopServer = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', loopOrigin || 'http://127.0.0.1');
      if (reqUrl.pathname.startsWith('/amazon/dp/')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>
          <h1 id="productTitle">Loop Test Product (B09XS7JWHH)</h1>
          <div id="customer_review-LOOP-1" data-hook="review">
            <i data-hook="review-star-rating">5.0 out of 5 stars</i>
            <a data-hook="review-title">Identical review across pages</a>
            <span data-hook="review-body">Exactly the same review body returned on every page to test loop termination.</span>
          </div>
          <ul class="a-pagination"><li class="a-last"><a href="${loopOrigin}/amazon/product-reviews/B09XS7JWHH?page=2">Next</a></li></ul>
        </body></html>`);
        return;
      }
      const pageNum = Number.parseInt(reqUrl.searchParams.get('page') ?? '2', 10);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><body>
        <h1 id="productTitle">Loop Test Product (B09XS7JWHH)</h1>
        <div id="customer_review-LOOP-1" data-hook="review">
          <i data-hook="review-star-rating">5.0 out of 5 stars</i>
          <a data-hook="review-title">Identical review across pages</a>
          <span data-hook="review-body">Exactly the same review body returned on every page to test loop termination.</span>
        </div>
        <ul class="a-pagination"><li class="a-last"><a href="${loopOrigin}/amazon/product-reviews/B09XS7JWHH?page=${pageNum + 1}">Next</a></li></ul>
      </body></html>`);
    });

    await new Promise<void>((resolveListen) => loopServer.listen(0, '127.0.0.1', resolveListen));
    const addr = loopServer.address() as AddressInfo;
    loopOrigin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await fixtureServer?.close();
    loopServer?.closeAllConnections?.();
    await new Promise<void>((resolveClose) => loopServer.close(() => resolveClose()));
  });

  it('blocks SSRF targets before launching Chromium', async () => {
    const module = createWorkerBrowserModule(createConfig(), {
      allowedFixtureOrigin: fixtureServer.origin,
    });

    await expect(
      module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: 'http://169.254.169.254/latest/meta-data/',
        maxReviews: 10,
        idempotencyKey: 'ssrf-1',
      }),
    ).rejects.toThrow();

    expect(module.resourceManager.activeCount).toBe(0);
  });

  it(
    'fails cleanly without fabricating reviews when selectors break and no adaptive LLM is configured',
    { timeout: 60000 },
    async () => {
      const module = createWorkerBrowserModule(
        createConfig({
          BROWSER_MODEL_API_KEY: '',
          BROWSER_MODEL_NAME: '',
        }),
        { allowedFixtureOrigin: fixtureServer.origin },
      );

      const run = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/changed-selectors`,
        maxReviews: 10,
        idempotencyKey: 'fi-changed-selectors',
      });

      expect(run.status).toBe('FAILED');
      const status = await module.provider.getRunStatus(run.runId);
      expect(status.errorMessage).toMatch(/adaptive model fallback is not configured/i);
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );

  it(
    'terminates pagination when repeated identical page fingerprints are encountered',
    { timeout: 60000 },
    async () => {
      const module = createWorkerBrowserModule(createConfig(), {
        allowedFixtureOrigin: loopOrigin,
      });

      const run = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: `${loopOrigin}/amazon/dp/B09XS7JWHH`,
        maxReviews: 20,
        idempotencyKey: 'fi-loop-stop',
      });

      expect(run.status).toBe('SUCCEEDED');
      const details = module.provider.getRunDetails(run.runId);
      expect(details?.checkpoints.length).toBe(1);
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );

  it('refuses silent local fallback when browserbase is selected without API key', async () => {
    const module = createWorkerBrowserModule(
      createConfig({
        BROWSER_PROVIDER: 'browserbase',
        BROWSERBASE_API_KEY: '',
      }),
      { allowedFixtureOrigin: fixtureServer.origin },
    );

    const run = await module.provider.start({
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
      maxReviews: 10,
      idempotencyKey: 'fi-bb-no-key',
    });

    expect(run.status).toBe('FAILED');
    const status = await module.provider.getRunStatus(run.runId);
    expect(status.errorMessage).toMatch(
      /not configured or missing credentials|BROWSERBASE_API_KEY/i,
    );
    expect(module.resourceManager.activeCount).toBe(0);
  });

  it('releases slot cleanly on missing Chrome binary and enforces concurrency timeout', async () => {
    const badChromeModule = createWorkerBrowserModule(
      createConfig({
        BROWSER_EXECUTABLE_PATH: 'C:\\nonexistent-path\\chrome-missing.exe',
      }),
      { allowedFixtureOrigin: fixtureServer.origin },
    );

    const failedRun = await badChromeModule.provider.start({
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
      maxReviews: 10,
      idempotencyKey: 'fi-bad-chrome',
    });

    expect(failedRun.status).toBe('FAILED');
    expect(badChromeModule.resourceManager.activeCount).toBe(0);

    const saturatedModule = createWorkerBrowserModule(
      createConfig({
        BROWSER_MAX_CONCURRENCY: '1',
        BROWSER_START_TIMEOUT_MS: '300',
      }),
      { allowedFixtureOrigin: fixtureServer.origin },
    );
    expect(saturatedModule.resourceManager.acquireSlot()).toBe(true);
    const timeoutRun = await saturatedModule.provider.start({
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      canonicalUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
      maxReviews: 10,
      idempotencyKey: 'fi-slot-timeout',
    });
    expect(timeoutRun.status).toBe('FAILED');
    const timeoutStatus = await saturatedModule.provider.getRunStatus(timeoutRun.runId);
    expect(timeoutStatus.errorMessage).toMatch(/concurrency slot/i);
    saturatedModule.resourceManager.releaseSlot();
  });
});

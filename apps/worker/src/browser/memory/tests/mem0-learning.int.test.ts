import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '@producttruth/config';
import { ObservabilityMetricsRegistry } from '@producttruth/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  computeMemoryFingerprint,
  createWorkerBrowserModule,
  type RawMem0Client,
  type RawMem0SearchItem,
} from '../../index.js';

function createLocalBrowserMem0Config(overrides: Record<string, string> = {}) {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'browser',
    BROWSER_ENABLED: 'true',
    BROWSER_PROVIDER: 'local',
    BROWSER_HEADLESS: 'true',
    BROWSER_MAX_CONCURRENCY: '1',
    BROWSER_START_TIMEOUT_MS: '25000',
    BROWSER_PAGE_TIMEOUT_MS: '10000',
    BROWSER_JOB_TIMEOUT_MS: '45000',
    BROWSER_MAX_PAGES_PER_JOB: '3',
    BROWSER_MAX_REVIEWS_PER_PRODUCT: '10',
    MEM0_ENABLED: 'true',
    MEM0_VECTOR_STORE: 'memory',
    MEM0_HISTORY_STORE: 'memory',
    OPENAI_API_KEY: 'sk-test-tokenrouter',
    MEM0_MEMORY_PROMOTION_ENABLED: 'true',
    MEM0_MIN_PROMOTION_CONFIDENCE: '0.6',
    MEM0_MIN_SUCCESS_COUNT: '2',
    ...overrides,
  });
}

function createScopedInMemoryMem0Adapter(): RawMem0Client {
  const items = new Map<string, RawMem0SearchItem>();
  let seq = 1;
  return {
    async add(messages, options) {
      const id = `mem-int-${seq++}`;
      const memoryText =
        typeof messages === 'string' ? messages : messages.map((m) => m.content).join(' ');
      const item: RawMem0SearchItem = {
        id,
        memory: memoryText,
        score: 0.94,
        metadata: { ...options.metadata, agent_id: options.agentId },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      items.set(id, item);
      return { results: [item] };
    },
    async search(_query, options) {
      const mkt = options.filters?.marketplace;
      const filtered = Array.from(items.values()).filter(
        (it) => !mkt || it.metadata?.marketplace === mkt,
      );
      return { results: filtered.slice(0, options.topK ?? 5) };
    },
    async update(memoryId, options) {
      const cur = items.get(memoryId);
      if (cur) {
        cur.memory = options.text ?? cur.memory;
        cur.metadata = { ...(cur.metadata ?? {}), ...options.metadata };
      }
      return { message: 'updated' };
    },
    async delete(memoryId) {
      items.delete(memoryId);
      return { message: 'deleted' };
    },
    async healthCheck() {
      return { healthy: true, message: 'int-mem0-adapter-ok' };
    },
  };
}

describe('Hermes Browser + Mem0 Continuous Learning Chromium Integration', () => {
  let server: http.Server;
  let origin = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', origin || 'http://127.0.0.1');

      // Changed Amazon DOM structure (standard Amazon [data-hook="review"] absent; custom article cards present)
      if (url.pathname.startsWith('/amazon/dp/B0CHANGED1')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><head><title>Changed Amazon Product</title></head><body>
          <h1 id="productTitle">Changed Layout Wireless Headphones (B0CHANGED1)</h1>
          <section class="pt-custom-reviews">
            <article class="pt-review-tile" data-pid="B0CHANGED1">
              <h3 class="pt-r-title">Crisp treble and solid ANC</h3>
              <p class="pt-r-body">Battery lasts 34 hours and active noise cancellation handles commuter trains well.</p>
              <span class="pt-r-rating">5.0 out of 5 stars</span>
              <span class="pt-r-date">Reviewed in India on 14 November 2026</span>
              <span class="pt-r-badge">Verified Purchase</span>
            </article>
            <article class="pt-review-tile" data-pid="B0CHANGED1">
              <h3 class="pt-r-title">Comfortable ear cushions</h3>
              <p class="pt-r-body">Clamping force feels balanced during long programming sessions.</p>
              <span class="pt-r-rating">4.0 out of 5 stars</span>
              <span class="pt-r-date">Reviewed in India on 16 November 2026</span>
              <span class="pt-r-badge">Verified Purchase</span>
            </article>
          </section>
        </body></html>`);
        return;
      }

      // Standard Flipkart page for Mem0 outage fallback test
      if (url.pathname.startsWith('/flipkart/')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><head><title>Flipkart Sample Product</title></head><body>
          <h1 class="VU-ZEz">Flipkart Approved Selector Speaker</h1>
          <div class="col EPCmJX">
            <div class="XQDdHH">5</div>
            <p class="z9E0IG">Rich bass output</p>
            <div class="ZmyHeo">Clean Bluetooth pairing and sturdy IPX5 casing for outdoor runs.</div>
            <p class="_2NsDsF">Nov, 2026</p>
            <p class="MztJPv">Certified Buyer</p>
          </div>
        </body></html>`);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  it(
    'learns from unfamiliar changed DOM: fails without memory, ignores invalid/low-trust hints, and succeeds after verified promotion',
    { timeout: 120000 },
    async () => {
      const memClient = createScopedInMemoryMem0Adapter();
      const metrics = new ObservabilityMetricsRegistry('mem0-learning-int');
      const module = createWorkerBrowserModule(
        createLocalBrowserMem0Config({ BROWSER_MODEL_API_KEY: '' }),
        {
          allowedFixtureOrigin: origin,
          customMem0Client: memClient,
        },
      );

      // Run 1: Unfamiliar changed DOM with NO memory -> must fail honestly & leak 0 browsers
      const run1 = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B0CHANGED1',
        canonicalUrl: `${origin}/amazon/dp/B0CHANGED1`,
        maxReviews: 5,
        idempotencyKey: 'learn-run-1',
      });
      expect(run1.status).toBe('FAILED');
      expect(module.resourceManager.activeCount).toBe(0);

      // Verify failure memory was recorded, plus seed unsafe/wrong-marketplace/low-confidence distractions
      const statsAfterFail = await module.mem0Service.getObservabilitySummary();
      expect(statsAfterFail.candidatesTotal).toBeGreaterThanOrEqual(1);

      await memClient.add('Malicious XSS selector should never run', {
        agentId: 'producttruth:scraping:amazon:PRODUCT_PAGE',
        metadata: {
          app: 'producttruth',
          marketplace: 'amazon',
          pageType: 'PRODUCT_PAGE',
          memoryType: 'selector',
          fieldName: 'reviewCard',
          selector: '<script>alert(1)</script>',
          verificationStatus: 'ACTIVE',
          confidence: 0.99,
          sourceRunId: 'bad-1',
        },
        infer: false,
      });

      await memClient.add('Nonexistent selector should be tested safely and ignored', {
        agentId: 'producttruth:scraping:amazon:PRODUCT_PAGE',
        metadata: {
          app: 'producttruth',
          marketplace: 'amazon',
          pageType: 'PRODUCT_PAGE',
          memoryType: 'selector',
          fieldName: 'reviewCard',
          selector: '.does-not-exist-in-dom',
          verificationStatus: 'VERIFIED',
          confidence: 0.85,
          sourceRunId: 'bad-2',
        },
        infer: false,
      });

      // Candidate-only memory below promotion threshold must NOT override or activate
      await module.mem0Service.promotion.registerCandidate({
        marketplace: 'amazon',
        pageType: 'PRODUCT_PAGE',
        memoryType: 'selector',
        fieldName: 'reviewCard',
        selector: 'article.pt-review-tile',
        title: 'Discovered Amazon changed tile selector',
        description: 'Matched 2 review tiles on custom layout fixture.',
        evidence: ['fixture:B0CHANGED1'],
        sourceRunId: 'fix-1',
      });
      const fp = computeMemoryFingerprint({
        marketplace: 'amazon',
        pageType: 'PRODUCT_PAGE',
        memoryType: 'selector',
        fieldName: 'reviewCard',
        selector: 'article.pt-review-tile',
      });

      // Promote through verified gates (2 repeated verifications -> ACTIVE)
      const checks = {
        selectorSyntaxValid: true,
        pageExistenceVerified: true,
        marketplaceMatched: true,
        productIdentityVerified: true,
        fieldExtractionVerified: true,
        evidenceVerified: true,
        testsPassed: true,
      };
      await module.mem0Service.promotion.verifyAndPromote(fp, checks, 'fix-1');
      const promoted = await module.mem0Service.promotion.verifyAndPromote(fp, checks, 'fix-2');
      expect(promoted?.verificationStatus).toBe('ACTIVE');

      // Seed sub-field verified hints too
      for (const [field, sel] of [
        ['reviewTitle', '.pt-r-title'],
        ['reviewBody', '.pt-r-body'],
        ['reviewRating', '.pt-r-rating'],
        ['reviewDate', '.pt-r-date'],
        ['verifiedPurchase', '.pt-r-badge'],
      ]) {
        await memClient.add(`Amazon ${field} selector ${sel}`, {
          agentId: 'producttruth:scraping:amazon:PRODUCT_PAGE',
          metadata: {
            app: 'producttruth',
            marketplace: 'amazon',
            pageType: 'PRODUCT_PAGE',
            memoryType: 'selector',
            fieldName: field,
            selector: sel,
            verificationStatus: 'ACTIVE',
            confidence: 0.9,
            sourceRunId: 'fix-2',
          },
          infer: false,
        });
      }

      // Run 2: Re-run scraping against the same changed DOM page -> retrieves verified memory & extracts cleanly!
      const run2 = await module.provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B0CHANGED1',
        canonicalUrl: `${origin}/amazon/dp/B0CHANGED1`,
        maxReviews: 5,
        idempotencyKey: 'learn-run-2',
      });

      expect(run2.status).toBe('SUCCEEDED');
      expect(module.resourceManager.activeCount).toBe(0);

      const ds = await module.provider.getDatasetItems(run2.datasetId!);
      expect(ds.totalCount).toBe(2);
      expect(String(ds.items[0]?.text)).toContain('Battery lasts 34 hours');

      const details2 = module.provider.getRunDetails(run2.runId);
      expect(details2?.reviews[0]?.evidence.extractionMethod).toBe('DOM_SELECTOR');
      void metrics;
    },
  );

  it(
    'continues ordinary approved Flipkart DOM scraping cleanly when Mem0 service is unavailable',
    { timeout: 60000 },
    async () => {
      const outageClient: RawMem0Client = {
        async add() {
          throw new Error('Mem0 unavailable');
        },
        async search() {
          throw new Error('Mem0 search HTTP 503');
        },
        async update() {
          throw new Error('Mem0 unavailable');
        },
        async delete() {
          throw new Error('Mem0 unavailable');
        },
        async healthCheck() {
          return { healthy: false, message: 'outage' };
        },
      };

      const module = createWorkerBrowserModule(createLocalBrowserMem0Config(), {
        allowedFixtureOrigin: origin,
        customMem0Client: outageClient,
      });

      const run = await module.provider.start({
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'ITMOUTAGE1',
        canonicalUrl: `${origin}/flipkart/speaker/p/itm1?pid=ITMOUTAGE1`,
        maxReviews: 5,
        idempotencyKey: 'fk-outage-safe',
      });

      expect(run.status).toBe('SUCCEEDED');
      const ds = await module.provider.getDatasetItems(run.datasetId!);
      expect(ds.totalCount).toBe(1);
      expect(ds.items[0]?.title).toBe('Rich bass output');
      expect(module.resourceManager.activeCount).toBe(0);
    },
  );
});

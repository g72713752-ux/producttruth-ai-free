import { describe, expect, it } from 'vitest';
import { createReviewNormalizer } from '../normalization/normalizers.js';
import { ApifyActorsScrapingProvider } from './apify-actors-provider.js';

const runLive = process.env.RUN_LIVE_APIFY_TESTS === 'true';
const describeLive = runLive ? describe : describe.skip;
const actorServiceUrl = process.env.APIFY_ACTOR_SERVICE_URL || 'http://127.0.0.1:8090';
const flipkartUrl =
  process.env.APIFY_TEST_FLIPKART_URL ||
  'https://www.flipkart.com/adidas-ampligy-m-running-shoes-men/product-reviews/itmab79cd4ce225d';
const amazonUrl = process.env.APIFY_TEST_AMAZON_URL || 'https://www.amazon.in/dp/B09XS7JWHH';

describeLive('Live local Apify actor service smoke', () => {
  it('health check reaches the local actor service', async () => {
    const provider = new ApifyActorsScrapingProvider({ baseUrl: actorServiceUrl });
    const health = await provider.healthCheck();
    expect(health.healthy).toBe(true);
    expect(health.provider).toBe('apify');
  });

  it(
    'Flipkart live run returns actor records that normalize into reviews',
    { timeout: 120000 },
    async () => {
      const provider = new ApifyActorsScrapingProvider({
        baseUrl: actorServiceUrl,
        maxPagesPerRun: 2,
      });
      const run = await provider.start({
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: process.env.APIFY_TEST_FLIPKART_PID || 'SHOG9XNXUXWNFUQY',
        canonicalUrl: flipkartUrl,
        maxReviews: 5,
        idempotencyKey: `live-fk-${Date.now()}`,
      });
      expect(run.provider).toBe('apify');
      expect(run.status).toBe('SUCCEEDED');
      const status = await provider.getRunStatus(run.runId);
      expect(status.status).toBe('SUCCEEDED');
      const page = await provider.getDatasetItems(run.datasetId as string);
      expect(page.items.length).toBeGreaterThan(0);
      const normalizer = createReviewNormalizer('flipkart');
      const outcomes = page.items.map((item) =>
        normalizer.normalize(item, {
          marketplace: 'flipkart',
          countryCode: 'IN',
          productExternalId: String(
            item.page_product_id ?? item.product_id ?? item.productExternalId ?? '',
          ),
          rawPayloadReference: 'live-smoke/flipkart.json#1',
        }),
      );
      expect(outcomes.some((o) => o.accepted)).toBe(true);
      const firstAccepted = outcomes.find((o) => o.accepted);
      expect(firstAccepted?.review?.reviewId).toBeTruthy();
      expect(firstAccepted?.review?.rating).toBeDefined();
      expect(firstAccepted?.review?.text || firstAccepted?.review?.title).toBeTruthy();
    },
  );

  it(
    'Amazon live run returns review rows or a sign-in gate error item without synthesis',
    { timeout: 120000 },
    async () => {
      const provider = new ApifyActorsScrapingProvider({ baseUrl: actorServiceUrl });
      const run = await provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: amazonUrl,
        maxReviews: 5,
        idempotencyKey: `live-amz-${Date.now()}`,
      });
      expect(run.provider).toBe('apify');
      expect(run.status).toBe('SUCCEEDED');
      const page = await provider.getDatasetItems(run.datasetId as string);
      expect(page.items.length).toBeGreaterThan(0);
      const errorItems = page.items.filter((item) => typeof item.error === 'string');
      const reviewItems = page.items.filter((item) => typeof item.reviewId === 'string');
      expect(errorItems.length + reviewItems.length).toBeGreaterThan(0);
      const normalizer = createReviewNormalizer('amazon');
      const outcomes = reviewItems.map((item) =>
        normalizer.normalize(item, {
          marketplace: 'amazon',
          countryCode: 'IN',
          productExternalId: 'B09XS7JWHH',
          rawPayloadReference: 'live-smoke/amazon.json#1',
        }),
      );
      if (errorItems.length > 0) {
        for (const item of errorItems) {
          const outcome = normalizer.normalize(item, {
            marketplace: 'amazon',
            countryCode: 'IN',
            productExternalId: 'B09XS7JWHH',
            rawPayloadReference: 'live-smoke/amazon.json#1',
          });
          expect(outcome.accepted).toBe(false);
        }
      }
      expect(outcomes.every((o) => o.accepted)).toBe(true);
    },
  );
});

#!/usr/bin/env node
/**
 * Live smoke for the local Apify Actor clone HTTP service.
 * Requires the actor service (default http://127.0.0.1:8090) and built packages.
 * Usage: node scripts/verify-live-apify.mjs
 */
import { loadConfig } from '../packages/config/dist/index.js';
import {
  ApifyActorsScrapingProvider,
  createReviewNormalizer,
} from '../packages/scraping-contracts/dist/index.js';

const config = loadConfig();
const provider = new ApifyActorsScrapingProvider({
  baseUrl: config.APIFY_ACTOR_SERVICE_URL || 'http://127.0.0.1:8090',
  flipkartActorId: config.APIFY_FLIPKART_ACTOR_ID,
  amazonActorId: config.APIFY_AMAZON_ACTOR_ID,
  requestTimeoutMs: config.APIFY_REQUEST_TIMEOUT_MS,
  runTimeoutMs: config.APIFY_RUN_TIMEOUT_MS,
  maxDurationMs: config.APIFY_MAX_DURATION_MS,
  maxReviewsPerProduct: config.APIFY_MAX_REVIEWS_PER_PRODUCT,
  maxPagesPerRun: Math.min(config.APIFY_MAX_PAGES_PER_RUN, 2),
  amazonSort: config.APIFY_AMAZON_SORT,
  token: config.APIFY_API_TOKEN || config.APIFY_TOKEN,
  proxyUrl: config.APIFY_PROXY_URL,
  flipkartProxyUrl: config.APIFY_FLIPKART_PROXY_URL,
  amazonProxyUrl: config.APIFY_AMAZON_PROXY_URL,
});

const health = await provider.healthCheck();
console.log(
  JSON.stringify(
    {
      health: { healthy: health.healthy, provider: health.provider, message: health.message },
      actorServiceUrl: config.APIFY_ACTOR_SERVICE_URL,
    },
    null,
    2,
  ),
);
if (!health.healthy) {
  process.exitCode = 1;
  process.exit();
}

const cases = [
  {
    marketplace: 'flipkart',
    countryCode: 'IN',
    productExternalId: process.env.APIFY_TEST_FLIPKART_PID || 'SHOG9XNXUXWNFUQY',
    canonicalUrl:
      process.env.APIFY_TEST_FLIPKART_URL ||
      'https://www.flipkart.com/adidas-ampligy-m-running-shoes-men/product-reviews/itmab79cd4ce225d',
    maxReviews: 5,
    idempotencyKey: `smoke-fk-${Date.now()}`,
  },
  {
    marketplace: 'amazon',
    countryCode: 'IN',
    productExternalId: process.env.APIFY_TEST_AMAZON_ASIN || 'B09XS7JWHH',
    canonicalUrl: process.env.APIFY_TEST_AMAZON_URL || 'https://www.amazon.in/dp/B09XS7JWHH',
    maxReviews: 5,
    idempotencyKey: `smoke-amz-${Date.now()}`,
  },
];

const results = [];
for (const input of cases) {
  const started = Date.now();
  const run = await provider.start(input);
  const status = await provider.getRunStatus(run.runId);
  const items = [];
  if (status.datasetId) {
    let cursor;
    do {
      const page = await provider.getDatasetItems(status.datasetId, cursor);
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  const normalizer = createReviewNormalizer(input.marketplace);
  const outcomes = items.map((item) =>
    normalizer.normalize(item, {
      marketplace: input.marketplace,
      countryCode: input.countryCode,
      productExternalId: String(
        input.marketplace === 'amazon'
          ? (item.productAsin ?? item.productOriginalAsin ?? input.productExternalId)
          : (item.page_product_id ?? item.product_id ?? input.productExternalId),
      ),
      rawPayloadReference: `smoke/${input.marketplace}.json#1`,
    }),
  );
  const accepted = outcomes.filter((o) => o.accepted);
  const rejected = outcomes.filter((o) => !o.accepted);
  const errorItems = items.filter((item) => typeof item.error === 'string');
  const signInGate = errorItems.some((item) =>
    /sign[\s_-]*in|logged[\s_-]*out|cookie/i.test(
      `${item.error ?? ''} ${item.errorDescription ?? ''}`,
    ),
  );
  results.push({
    marketplace: input.marketplace,
    runId: run.runId,
    actorId: run.actorId,
    provider: run.provider,
    status: status.status,
    estimatedCostUsd: run.estimatedCostUsd,
    actualCostUsd: status.actualCostUsd,
    durationMs: Date.now() - started,
    rawItems: items.length,
    errorItems: errorItems.length,
    signInGate,
    acceptedReviews: accepted.length,
    rejectedItems: rejected.length,
    rejectionReasons: [...new Set(rejected.flatMap((outcome) => outcome.reasonCodes))],
    sampleNormalizedReview: accepted[0]?.review
      ? {
          reviewId: accepted[0].review.reviewId,
          rating: accepted[0].review.rating,
          title: accepted[0].review.title,
          text: accepted[0].review.text?.slice(0, 140),
          reviewDate: accepted[0].review.reviewDate,
          verifiedPurchase: accepted[0].review.verifiedPurchase,
          helpfulVotes: accepted[0].review.helpfulVotes,
          variant: accepted[0].review.variant,
          sourceUrl: accepted[0].review.sourceUrl,
        }
      : null,
    errorItem:
      errorItems.length > 0
        ? {
            error: errorItems[0].error,
            errorDescription: errorItems[0].errorDescription,
          }
        : null,
  });
}

console.log(JSON.stringify({ results }, null, 2));
const flipkartResult = results.find((r) => r.marketplace === 'flipkart');
if (flipkartResult && flipkartResult.acceptedReviews === 0) {
  process.exitCode = 1;
}

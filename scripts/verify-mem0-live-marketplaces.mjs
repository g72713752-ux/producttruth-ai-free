import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { getMetricsRegistry } from '../packages/logger/dist/index.js';
import {
  buildMem0Config,
  createStagehandModule,
  OfficialMem0SdkClient,
} from '../apps/worker/dist/stagehand/index.js';

const ROOT = process.cwd();
const OUT_DIR = resolve(ROOT, 'artifacts/mem0-integration');
mkdirSync(OUT_DIR, { recursive: true });

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile(resolve(ROOT, '.env'));

function redactUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return raw;
  }
}

const LIVE_PRODUCTS = [
  {
    marketplace: 'amazon',
    bucket: 'high-volume',
    externalId: 'B07L8KNP5F',
    url: 'https://www.amazon.in/dp/B07L8KNP5F',
  },
  {
    marketplace: 'amazon',
    bucket: 'mixed-rating',
    externalId: 'B0H29V5PRZ',
    url: 'https://www.amazon.in/dp/B0H29V5PRZ',
  },
  {
    marketplace: 'amazon',
    bucket: 'zero-reviews',
    externalId: 'B07DDBMVZT',
    url: 'https://www.amazon.in/dp/B07DDBMVZT',
  },
  {
    marketplace: 'flipkart',
    bucket: 'high-volume',
    externalId: 'ACCGKXHYZECYJRTS',
    url: 'https://www.flipkart.com/goboult-z40-enc-mic-60hr-battery-metal-finish-low-latency-5-3v-bluetooth/p/itm21d4f04d5f53e?pid=ACCGKXHYZECYJRTS',
  },
  {
    marketplace: 'flipkart',
    bucket: 'zero-reviews',
    externalId: 'ACCHTDGBQBGYHGMY',
    url: 'https://www.flipkart.com/sagaft-x1073-wireless-enc-earbuds-touch-control-long-battery-backup-bluetooth/p/itme27cc3a6437c4?pid=ACCHTDGBQBGYHGMY',
  },
];

async function main() {
  const appConfig = loadConfig({
    ...process.env,
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: 'true',
    STAGEHAND_BROWSER_PROVIDER: 'local',
    STAGEHAND_HEADLESS: 'true',
    STAGEHAND_BROWSER_MAX_CONCURRENCY: '1',
    STAGEHAND_MAX_PAGES_PER_JOB: '2',
    STAGEHAND_MAX_REVIEWS_PER_PRODUCT: '5',
    MEM0_ENABLED: 'true',
    MEM0_MODE: 'oss',
    MEM0_VECTOR_STORE: 'memory',
    MEM0_HISTORY_STORE: 'memory',
    MEM0_LLM_PROVIDER: 'tokenrouter',
    MEM0_EMBEDDER_PROVIDER: 'fastembed',
    MEM0_EMBEDDER_MODEL: 'fast-bge-small-en-v1.5',
    MEM0_MEMORY_PROMOTION_ENABLED: 'true',
    MEM0_MIN_PROMOTION_CONFIDENCE: '0.6',
    MEM0_MIN_SUCCESS_COUNT: '2',
  });

  const sdkClient = new OfficialMem0SdkClient(buildMem0Config(appConfig));
  const module = createStagehandModule(appConfig, { customMem0Client: sdkClient });

  const results = [];
  for (const target of LIVE_PRODUCTS) {
    const t0 = Date.now();
    const run = await module.provider.start({
      marketplace: target.marketplace,
      countryCode: 'IN',
      productExternalId: target.externalId,
      canonicalUrl: target.url,
      maxReviews: 5,
      idempotencyKey: `mem0-live-${target.marketplace}-${target.externalId}-${Date.now()}`,
    });
    const ds = run.datasetId
      ? await module.provider.getDatasetItems(run.datasetId)
      : { totalCount: 0, items: [] };
    const details = module.provider.getRunDetails(run.runId);
    const items = ds.items ?? [];
    const validatedWithTextAndRating = items.filter(
      (i) => typeof i.text === 'string' && i.text.length > 0 && typeof i.rating === 'number',
    ).length;

    results.push({
      marketplace: target.marketplace,
      bucket: target.bucket,
      urlRedacted: redactUrl(target.url),
      status: details?.status ?? run.status,
      blockedReason: details?.blockedReason ?? null,
      extractedReviews: items.length,
      validatedWithTextAndRating,
      rejectedReviews: details?.invalidRecords?.length ?? 0,
      durationMs: Date.now() - t0,
      activeBrowsersAfter: module.resourceManager.activeCount,
    });
  }

  // Repeated run on Amazon high-volume to observe Mem0 search hits on warm cache/vector index
  const warmRun = await module.provider.start({
    marketplace: 'amazon',
    countryCode: 'IN',
    productExternalId: 'B07L8KNP5F',
    canonicalUrl: 'https://www.amazon.in/dp/B07L8KNP5F',
    maxReviews: 5,
    idempotencyKey: `mem0-live-warm-${Date.now()}`,
  });

  const mem0Summary = await module.mem0Service.getObservabilitySummary();
  const metrics = getMetricsRegistry('worker').snapshot();
  const amzReviewsOk = results.filter(
    (r) => r.marketplace === 'amazon' && r.extractedReviews > 0,
  ).length;
  const fkReviewsOk = results.filter(
    (r) => r.marketplace === 'flipkart' && r.extractedReviews > 0,
  ).length;
  const zeroLeaks =
    results.every((r) => r.activeBrowsersAfter === 0) && module.resourceManager.activeCount === 0;

  const liveStatus = !zeroLeaks
    ? 'FAILED'
    : amzReviewsOk > 0 && fkReviewsOk > 0
      ? 'PASSED'
      : 'PARTIAL';

  const output = {
    generatedAt: new Date().toISOString(),
    status: liveStatus,
    amazonWithReviews: amzReviewsOk,
    flipkartWithReviews: fkReviewsOk,
    zeroLeakedBrowsers: zeroLeaks,
    warmRepeatRunStatus: warmRun.status,
    mem0Observability: mem0Summary,
    mem0Metrics: metrics.mem0,
    scrapingEffectiveness: metrics.scrapingEffectiveness,
    products: results,
  };

  writeFileSync(
    resolve(OUT_DIR, 'live-marketplaces.json'),
    JSON.stringify(output, null, 2),
    'utf8',
  );
  console.log('MEM0_LIVE_MARKETPLACES_STATUS=' + liveStatus, {
    amzReviewsOk,
    fkReviewsOk,
    zeroLeaks,
  });
}

main().catch((err) => {
  console.error('verify-mem0-live-marketplaces failed:', err);
  process.exit(1);
});

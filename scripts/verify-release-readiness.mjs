import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  OpenAICompatibleAIProvider,
  ProductIntelligencePipeline,
} from '../packages/ai-contracts/dist/index.js';
import { loadConfig } from '../packages/config/dist/index.js';
import { QUEUE_NAMES } from '../packages/shared-contracts/dist/index.js';
import {
  resolvePipelineAIProvider,
  SupabasePipelineBackend,
} from '../apps/worker/dist/pipeline/index.js';
import { BrowserFactory, createStagehandModule } from '../apps/worker/dist/stagehand/index.js';

const requireFromApi = createRequire(resolve(process.cwd(), 'apps/api/package.json'));
const { createClient } = requireFromApi('@supabase/supabase-js');
const { Queue } = requireFromApi('bullmq');

const ROOT = process.cwd();
const OUT_DIR = resolve(ROOT, 'artifacts/release-readiness');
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
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(resolve(ROOT, '.env'));

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
const REDIS_URL = process.env.REDIS_URL;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.tokenrouter.com/v1';
const AI_MODEL = process.env.AI_MODEL || 'deepseek/deepseek-v4.1-flash-1017-free';

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !SUPABASE_SECRET_KEY || !REDIS_URL) {
  console.error('Missing required Supabase or Redis environment variables.');
  process.exit(1);
}

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const API_BASE = 'http://127.0.0.1:4000/api/v1';

async function apiJson(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

async function waitForHttpReady(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for HTTP ready at ${url}`);
}

function spawnNodeProcess(label, scriptPath, extraEnv = {}) {
  const logs = [];
  const child = spawn(process.execPath, [scriptPath], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString('utf8')));
  return { label, child, logs };
}

async function stopProcess(proc) {
  if (!proc?.child || proc.child.killed || proc.child.exitCode !== null) return;
  proc.child.kill('SIGTERM');
  await Promise.race([
    new Promise((res) => proc.child.once('exit', res)),
    new Promise((res) => setTimeout(res, 5000)),
  ]);
  if (proc.child.exitCode === null) {
    proc.child.kill('SIGKILL');
  }
}

async function waitForAnalysisJobTerminal(jobId, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data, error } = await supabaseAdmin
      .from('analysis_jobs')
      .select(
        'id, status, progress, collected_review_count, qualified_review_count, error_code, error_message',
      )
      .eq('id', jobId)
      .maybeSingle();
    if (error) throw new Error(`Supabase job poll failed: ${error.message}`);
    if (data && ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(data.status)) {
      return data;
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error(`Timed out waiting for job ${jobId} completion`);
}

const MARKETPLACE_MATRIX = [
  // Amazon IN
  {
    marketplace: 'amazon',
    bucket: 'high-volume',
    externalId: 'B07L8KNP5F',
    url: 'https://www.amazon.in/dp/B07L8KNP5F',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'amazon',
    bucket: 'high-volume-2',
    externalId: 'B0BS1RT9S2',
    url: 'https://www.amazon.in/dp/B0BS1RT9S2',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'amazon',
    bucket: 'medium-volume',
    externalId: 'B0HK7XKRZ9',
    url: 'https://www.amazon.in/dp/B0HK7XKRZ9',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'amazon',
    bucket: 'mixed-rating',
    externalId: 'B0H29V5PRZ',
    url: 'https://www.amazon.in/dp/B0H29V5PRZ',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'amazon',
    bucket: 'few-reviews',
    externalId: 'B0FJ9Z4F2M',
    url: 'https://www.amazon.in/dp/B0FJ9Z4F2M',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'amazon',
    bucket: 'zero-reviews',
    externalId: 'B07DDBMVZT',
    url: 'https://www.amazon.in/dp/B07DDBMVZT',
    expected: 'zero_reviews_allowed',
  },
  // Flipkart
  {
    marketplace: 'flipkart',
    bucket: 'high-volume',
    externalId: 'ACCGKXHYZECYJRTS',
    url: 'https://www.flipkart.com/goboult-z40-enc-mic-60hr-battery-metal-finish-low-latency-5-3v-bluetooth/p/itm21d4f04d5f53e?pid=ACCGKXHYZECYJRTS',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'flipkart',
    bucket: 'high-volume-category-phone',
    externalId: 'MOBGTAGPTB3VS24W',
    url: 'https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'flipkart',
    bucket: 'mixed-rating',
    externalId: 'ACCHBT9NNGFNAPZM',
    url: 'https://www.flipkart.com/bullstorm-ultrapod-pink-bluetooth/p/itmec157fda4c362?pid=ACCHBT9NNGFNAPZM',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'flipkart',
    bucket: 'few-reviews',
    externalId: 'ACCHNENNZUDRQPU6',
    url: 'https://www.flipkart.com/olywin-wireless-neckband-earphones-deep-bass-long-battery-life-bluetooth/p/itm0b027843ed2b7?pid=ACCHNENNZUDRQPU6',
    expected: 'reviews_expected',
  },
  {
    marketplace: 'flipkart',
    bucket: 'zero-reviews',
    externalId: 'ACCHTDGBQBGYHGMY',
    url: 'https://www.flipkart.com/sagaft-x1073-wireless-enc-earbuds-touch-control-long-battery-backup-bluetooth/p/itme27cc3a6437c4?pid=ACCHTDGBQBGYHGMY',
    expected: 'zero_reviews_allowed',
  },
];

const BENCHMARK_REVIEWS = [
  {
    id: 'bench-r1',
    title: 'Excellent noise cancellation and battery',
    text: 'ANC cuts out metro noise well and battery lasts over 35 hours easily on a single charge.',
    rating: 5,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 5).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r2',
    title: 'Good sound but tight clamp force',
    text: 'Audio clarity is crisp with balanced bass, though earcups feel tight after two hours.',
    rating: 4,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 10).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r3',
    title: 'Microphone picks up wind outside',
    text: 'Bluetooth connection stays stable indoors, yet call mic struggles outdoors on windy streets.',
    rating: 3,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 14).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r4',
    title: 'Charging port stopped working',
    text: 'USB-C charging port died within three weeks and warranty replacement took ten days.',
    rating: 1,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 20).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r5',
    title: 'Solid build quality for travel',
    text: 'Hinges feel sturdy and carrying pouch fits easily into my laptop backpack.',
    rating: 5,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 25).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r6',
    title: 'Average multipoint switching',
    text: 'Switching between laptop and phone lags sometimes, though battery backup remains reliable.',
    rating: 3,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 30).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r7',
    title: 'Terrible left earcup rattle',
    text: 'Left speaker rattles at medium volume and plastic creaks every time you move your jaw.',
    rating: 2,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 35).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r8',
    title: 'Worth the sale price',
    text: 'Got it during a festival sale; fast charging delivers hours of playback in ten minutes.',
    rating: 4,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 40).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
  {
    id: 'bench-r9',
    title: 'Decent comfort for WFH meetings',
    text: 'Lightweight on the head for four hour calls, slightly warm cushions in humid weather.',
    rating: 4,
    ratingScale: 5,
    reviewDate: new Date(Date.now() - 86400_000 * 45).toISOString(),
    qualityClassification: 'QUALIFIED',
    qualityReasonCodes: [],
  },
];

async function runPhase1AiReliability(report) {
  console.log('[Phase 1] Running TokenRouter / DeepSeek reliability benchmark...');
  if (!OPENAI_API_KEY) {
    report.liveAiVerification = {
      status: 'BLOCKED',
      reason: 'OPENAI_API_KEY is not configured in environment.',
    };
    return;
  }

  // Verify no-mock guardrail strictly
  const missingCredConfig = loadConfig({
    ...process.env,
    NODE_ENV: 'production',
    APP_ENV: 'production',
    AI_PROVIDER: 'tokenrouter',
    OPENAI_API_KEY: '',
  });
  let silentMockRefused = false;
  try {
    resolvePipelineAIProvider(missingCredConfig);
  } catch (err) {
    silentMockRefused = /refusing silent MockAIProvider fallback/i.test(
      err instanceof Error ? err.message : String(err),
    );
  }

  const provider = new OpenAICompatibleAIProvider({
    providerId: 'tokenrouter',
    apiKey: OPENAI_API_KEY,
    baseUrl: OPENAI_BASE_URL,
    model: AI_MODEL,
    timeoutMs: 120_000,
    maxRetries: 2,
    retryBaseDelayMs: 1000,
  });

  const pipeline = new ProductIntelligencePipeline(provider);
  let sentiments = [];
  let aspectExtraction = { reviewAspects: [], aspectSummaries: [] };
  let benchmarkError = null;

  try {
    sentiments = await pipeline.runSentimentAnalysis(BENCHMARK_REVIEWS);
    aspectExtraction = await pipeline.runAspectExtraction(BENCHMARK_REVIEWS, 'Headphones');
  } catch (err) {
    benchmarkError = err instanceof Error ? err.message : String(err);
  }

  const telemetry = provider.getTelemetrySnapshot();
  const uniqueSentimentIds = new Set(sentiments.map((s) => s.reviewId)).size;
  const sortedLatencies = [...telemetry.latenciesMs].sort((a, b) => a - b);
  const avgLatencyMs =
    telemetry.successes > 0 ? Math.round(telemetry.totalLatencyMs / telemetry.successes) : 0;
  const p95LatencyMs =
    sortedLatencies.length > 0
      ? sortedLatencies[
          Math.min(sortedLatencies.length - 1, Math.floor(sortedLatencies.length * 0.95))
        ]
      : 0;

  const passedBenchmark =
    !benchmarkError &&
    sentiments.length === BENCHMARK_REVIEWS.length &&
    uniqueSentimentIds === BENCHMARK_REVIEWS.length &&
    aspectExtraction.reviewAspects.length > 0 &&
    silentMockRefused;

  report.liveAiVerification = {
    status: passedBenchmark ? 'PASSED' : benchmarkError ? 'FAILED' : 'PARTIAL',
    model: AI_MODEL,
    baseUrl: OPENAI_BASE_URL,
    batchSize: 3,
    reviewCount: BENCHMARK_REVIEWS.length,
    sentimentsReturned: sentiments.length,
    uniqueSentimentReviewIds: uniqueSentimentIds,
    aspectsExtracted: aspectExtraction.reviewAspects.length,
    aspectSummariesCount: aspectExtraction.aspectSummaries.length,
    silentMockFallbackRefused: silentMockRefused,
    error: benchmarkError,
    telemetry: {
      requests: telemetry.requests,
      successes: telemetry.successes,
      failures: telemetry.failures,
      retries: telemetry.retries,
      http429: telemetry.http429,
      http5xx: telemetry.http5xx,
      timeouts: telemetry.timeouts,
      malformed: telemetry.malformed,
      avgLatencyMs,
      p95LatencyMs,
      latenciesMs: telemetry.latenciesMs,
    },
  };
}

async function runPhase2MarketplaceMatrix(report, cleanupTracker) {
  console.log('[Phase 2] Running expanded Stagehand local Chromium marketplace matrix...');
  const config = loadConfig({
    ...process.env,
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: 'true',
    STAGEHAND_BROWSER_PROVIDER: 'local',
    STAGEHAND_HEADLESS: 'true',
    STAGEHAND_BROWSER_MAX_CONCURRENCY: '1',
    STAGEHAND_PAGE_TIMEOUT_MS: '30000',
    STAGEHAND_JOB_TIMEOUT_MS: '60000',
    STAGEHAND_MAX_PAGES_PER_JOB: '2',
    STAGEHAND_MAX_REVIEWS_PER_PRODUCT: '5',
  });

  const stagehandMod = createStagehandModule(config);
  const results = [];
  let succeededAmazonUrl = null;
  let firstAmazonReviews = [];

  for (const item of MARKETPLACE_MATRIX) {
    const started = Date.now();
    try {
      const run = await stagehandMod.provider.start({
        marketplace: item.marketplace,
        countryCode: 'IN',
        productExternalId: item.externalId,
        canonicalUrl: item.url,
        maxReviews: 5,
        idempotencyKey: `rel-${item.marketplace}-${item.externalId}-${Date.now()}`,
      });
      const details = stagehandMod.provider.getRunDetails(run.runId);
      let items = [];
      if (run.datasetId) {
        const ds = await stagehandMod.provider.getDatasetItems(run.datasetId);
        items = ds.items ?? [];
      }

      const withRating = items.filter((r) => typeof r.rating === 'number').length;
      const withText = items.filter((r) => typeof r.text === 'string' && r.text.length > 0).length;
      const withDate = items.filter((r) => typeof r.reviewDate === 'string').length;
      const withVerified = items.filter((r) => typeof r.verifiedPurchase === 'boolean').length;

      results.push({
        marketplace: item.marketplace,
        bucket: item.bucket,
        externalId: item.externalId,
        status: details?.status ?? run.status,
        blockedReason: details?.blockedReason ?? null,
        collectedCount: items.length,
        withRating,
        withText,
        withDate,
        withVerified,
        pagesProcessed: details?.metrics.pagesProcessed ?? 0,
        durationMs: Date.now() - started,
        activeBrowsersAfterRun: stagehandMod.resourceManager.activeCount,
      });

      if (item.marketplace === 'amazon' && items.length > 0 && !succeededAmazonUrl) {
        succeededAmazonUrl = item;
        firstAmazonReviews = items;
      }
    } catch (err) {
      results.push({
        marketplace: item.marketplace,
        bucket: item.bucket,
        externalId: item.externalId,
        status: 'FAILED',
        blockedReason: err instanceof Error ? err.message : String(err),
        collectedCount: 0,
        durationMs: Date.now() - started,
        activeBrowsersAfterRun: stagehandMod.resourceManager.activeCount,
      });
    }
  }

  // Test Supabase deduplication on repeated collection if we retrieved real items
  let deduplicationCheck = { status: 'UNVERIFIED', insertedFirst: 0, deduplicatedSecond: 0 };
  if (firstAmazonReviews.length > 0 && succeededAmazonUrl) {
    const prodId = randomUUID();
    const listingId = randomUUID();
    const rawFileId = randomUUID();
    const nowIso = new Date().toISOString();

    await supabaseAdmin.from('products').insert({
      id: prodId,
      name: 'Release Readiness Dedup Test Product',
      brand: 'TestBrand',
      category: 'Electronics',
      created_at: nowIso,
      updated_at: nowIso,
    });
    cleanupTracker.productIds.push(prodId);

    await supabaseAdmin.from('product_listings').insert({
      id: listingId,
      product_id: prodId,
      marketplace: 'amazon',
      country_code: 'IN',
      external_product_id: succeededAmazonUrl.externalId,
      canonical_url: succeededAmazonUrl.url,
      created_at: nowIso,
    });

    await supabaseAdmin.from('raw_dataset_files').insert({
      id: rawFileId,
      scraping_run_id: null,
      product_listing_id: listingId,
      storage_bucket: 'raw-datasets',
      storage_path: `release-readiness/${prodId}.json`,
      record_count: firstAmazonReviews.length,
      byte_size: 100,
      sha256: 'release-readiness-sha',
      provider: 'stagehand',
      actor_id: 'stagehand:amazon:local',
      actor_version: 'v1',
      normalization_version: 'v1.0.0',
      is_sample: false,
      created_at: nowIso,
    });

    const backend = new SupabasePipelineBackend(supabaseAdmin);
    const makeRows = () =>
      firstAmazonReviews.map((r, idx) => ({
        id: randomUUID(),
        product_listing_id: listingId,
        source_review_id: r.reviewId ? String(r.reviewId) : null,
        rating: typeof r.rating === 'number' ? r.rating : null,
        rating_scale: 5,
        title: typeof r.title === 'string' ? r.title : null,
        review_text: typeof r.text === 'string' ? r.text : null,
        review_date: typeof r.reviewDate === 'string' ? r.reviewDate : null,
        verified_purchase: typeof r.verifiedPurchase === 'boolean' ? r.verifiedPurchase : null,
        helpful_votes: typeof r.helpfulVotes === 'number' ? r.helpfulVotes : null,
        variant: null,
        source_url: succeededAmazonUrl.url,
        content_hash: `rel-hash-${idx}-${String(r.text ?? '').slice(0, 24)}`,
        raw_dataset_file_id: rawFileId,
        is_sample: false,
        scraped_at: nowIso,
        created_at: nowIso,
      }));

    const firstUpsert = await backend.upsertReviewsIdempotently(listingId, makeRows());
    const secondUpsert = await backend.upsertReviewsIdempotently(listingId, makeRows());
    deduplicationCheck = {
      status:
        firstUpsert.insertedCount === firstAmazonReviews.length &&
        secondUpsert.insertedCount === 0 &&
        secondUpsert.deduplicatedCount === firstAmazonReviews.length
          ? 'PASSED'
          : 'FAILED',
      insertedFirst: firstUpsert.insertedCount,
      deduplicatedSecond: secondUpsert.deduplicatedCount,
    };
  }

  const amazonRows = results.filter((r) => r.marketplace === 'amazon');
  const flipkartRows = results.filter((r) => r.marketplace === 'flipkart');
  const amazonWithReviews = amazonRows.filter((r) => r.collectedCount > 0).length;
  const flipkartWithReviews = flipkartRows.filter((r) => r.collectedCount > 0).length;
  const zeroLeaks = results.every((r) => r.activeBrowsersAfterRun === 0);

  let status = 'PARTIAL';
  if (!zeroLeaks) status = 'FAILED';
  else if (
    amazonWithReviews > 0 &&
    flipkartWithReviews > 0 &&
    deduplicationCheck.status === 'PASSED'
  ) {
    status = 'PASSED';
  } else if (amazonWithReviews === 0 && flipkartWithReviews === 0) {
    status = 'BLOCKED';
  }

  report.marketplaceReliability = {
    status,
    amazonTested: amazonRows.length,
    amazonSucceededWithReviews: amazonWithReviews,
    flipkartTested: flipkartRows.length,
    flipkartSucceededWithReviews: flipkartWithReviews,
    zeroLeakedBrowsers: zeroLeaks,
    deduplicationCheck,
    products: results,
  };
}

async function runPhase3BrowserbaseCheck(report) {
  console.log('[Phase 3] Checking Browserbase & Local Chromium providers...');
  const hasBbKey = Boolean(process.env.BROWSERBASE_API_KEY);
  let missingKeyRefusedFallback = false;
  try {
    await BrowserFactory.createBrowser({
      enabled: true,
      browserProvider: 'browserbase',
      headless: true,
      maxConcurrency: 1,
      browserStartTimeoutMs: 10000,
      pageTimeoutMs: 10000,
      jobTimeoutMs: 20000,
      maxPagesPerJob: 2,
      maxReviewsPerProduct: 5,
      maxRetries: 1,
      modelProvider: '',
      modelName: '',
      modelApiKey: '',
      modelBaseUrl: '',
      browserbaseApiKey: '',
      browserbaseProjectId: '',
      chromeExecutablePath: '',
    });
  } catch (err) {
    missingKeyRefusedFallback = /BROWSERBASE_API_KEY is required/i.test(
      err instanceof Error ? err.message : String(err),
    );
  }

  let browserbaseLive = {
    status: hasBbKey ? 'UNVERIFIED' : 'BLOCKED',
    reason: hasBbKey
      ? 'Configured'
      : 'BROWSERBASE_API_KEY / BROWSERBASE_PROJECT_ID not configured in environment.',
    missingKeyRefusesLocalFallback: missingKeyRefusedFallback,
  };

  if (hasBbKey) {
    let browser = null;
    try {
      browser = await BrowserFactory.createBrowser({
        enabled: true,
        browserProvider: 'browserbase',
        headless: true,
        maxConcurrency: 1,
        browserStartTimeoutMs: 30000,
        pageTimeoutMs: 30000,
        jobTimeoutMs: 60000,
        maxPagesPerJob: 2,
        maxReviewsPerProduct: 5,
        maxRetries: 1,
        modelProvider: '',
        modelName: '',
        modelApiKey: '',
        modelBaseUrl: '',
        browserbaseApiKey: process.env.BROWSERBASE_API_KEY || '',
        browserbaseProjectId: process.env.BROWSERBASE_PROJECT_ID || '',
        chromeExecutablePath: '',
      });
      await browser.close();
      browser = null;
      browserbaseLive = {
        status: 'PASSED',
        reason: 'Live Browserbase session launched and closed cleanly.',
        missingKeyRefusesLocalFallback: missingKeyRefusedFallback,
      };
    } catch (err) {
      if (browser) await browser.close().catch(() => undefined);
      browserbaseLive = {
        status: 'FAILED',
        reason: err instanceof Error ? err.message : String(err),
        missingKeyRefusesLocalFallback: missingKeyRefusedFallback,
      };
    }
  }

  report.browserProviders = {
    localChromium: {
      status: report.marketplaceReliability?.zeroLeakedBrowsers ? 'PASSED' : 'PARTIAL',
    },
    browserbaseCloud: browserbaseLive,
  };
}

async function runPhase4ConcurrentWorkersApiAndLoad(report, cleanupTracker) {
  console.log(
    '[Phase 4] Running standalone worker + API + concurrency + observability load check...',
  );
  const workerEnv = {
    APP_ENV: 'staging',
    PERSISTENCE_MODE: 'supabase',
    QUEUE_MODE: 'bullmq',
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: 'true',
    STAGEHAND_BROWSER_PROVIDER: 'local',
    STAGEHAND_HEADLESS: 'true',
    STAGEHAND_MAX_REVIEWS_PER_PRODUCT: '5',
    STAGEHAND_MAX_PAGES_PER_JOB: '2',
    WORKER_CONCURRENCY: '1',
    AI_PROVIDER: 'tokenrouter',
    AI_MODEL,
    OPENAI_BASE_URL,
  };

  const apiProc = spawnNodeProcess('api', resolve(ROOT, 'apps/api/dist/main.js'), workerEnv);
  const worker1 = spawnNodeProcess('worker-1', resolve(ROOT, 'apps/worker/dist/main.js'), {
    ...workerEnv,
    WORKER_HEALTH_PORT: '4101',
  });
  const worker2 = spawnNodeProcess('worker-2', resolve(ROOT, 'apps/worker/dist/main.js'), {
    ...workerEnv,
    WORKER_HEALTH_PORT: '4102',
  });

  try {
    await Promise.all([
      waitForHttpReady('http://127.0.0.1:4000/api/v1/health/ready', 60000),
      waitForHttpReady('http://127.0.0.1:4101/health/ready', 60000),
      waitForHttpReady('http://127.0.0.1:4102/health/ready', 60000),
    ]);

    const email = `rel-readiness-${Date.now()}@producttruth.test`;
    const password = `RelTest!${randomUUID().slice(0, 8)}`;
    const { data: userData, error: userErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (userErr || !userData.user) {
      throw new Error(`Failed creating release readiness test user: ${userErr?.message}`);
    }
    cleanupTracker.userIds.push(userData.user.id);

    const supabaseUserClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signInData, error: signInErr } = await supabaseUserClient.auth.signInWithPassword(
      { email, password },
    );
    if (signInErr || !signInData.session?.access_token) {
      throw new Error(`Failed signing in test user: ${signInErr?.message}`);
    }
    const token = signInData.session.access_token;

    // Seed two real products + enqueue through real API -> BullMQ -> 2 concurrent workers + live TokenRouter AI
    const jobInputs = [
      {
        url: 'https://www.amazon.in/dp/B07L8KNP5F',
        mode: 'standard',
        reviewLimit: 10,
      },
      {
        url: 'https://www.flipkart.com/goboult-z40-enc-mic-60hr-battery-metal-finish-low-latency-5-3v-bluetooth/p/itm21d4f04d5f53e?pid=ACCGKXHYZECYJRTS',
        mode: 'sample',
        reviewLimit: 10,
      },
    ];

    const createdResponses = await Promise.all(
      jobInputs.map((payload) =>
        apiJson('/analyze', {
          method: 'POST',
          token,
          body: JSON.stringify(payload),
        }),
      ),
    );

    for (const res of createdResponses) {
      if (res.status !== 201 && res.status !== 200) {
        throw new Error(`POST /analyze returned ${res.status}: ${JSON.stringify(res.body)}`);
      }
      cleanupTracker.jobIds.push(res.body.jobId);
      cleanupTracker.productIds.push(res.body.productId);
    }

    // Concurrent API load burst (15 parallel authenticated + health requests)
    const apiLoadStart = Date.now();
    const loadResponses = await Promise.all([
      ...Array.from({ length: 5 }, () => apiJson('/products', { token })),
      ...Array.from({ length: 5 }, () => apiJson('/data-lab/datasets', { token })),
      ...Array.from({ length: 5 }, () => apiJson('/health/metrics')),
    ]);
    const apiLoadDurationMs = Date.now() - apiLoadStart;
    const allApiLoad200 = loadResponses.every((r) => r.status === 200);

    const terminalJobs = await Promise.all(
      createdResponses.map((r) => waitForAnalysisJobTerminal(r.body.jobId, 240000)),
    );

    const liveJob = terminalJobs[0];
    const sampleJob = terminalJobs[1];

    // Check API metrics + worker metrics
    const apiMetricsRes = await apiJson('/health/metrics');
    const w1Metrics = await (await fetch('http://127.0.0.1:4101/health/metrics')).json();
    const w2Metrics = await (await fetch('http://127.0.0.1:4102/health/metrics')).json();

    // Check BullMQ queue drained cleanly
    const queue = new Queue(QUEUE_NAMES.PRODUCT_SCRAPE, {
      connection: { url: REDIS_URL, maxRetriesPerRequest: null },
    });
    const queueCounts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
    await queue.close();

    // Verify real TokenRouter provider was recorded in review_analyses for live job
    let aiProvidersRecorded = [];
    if (liveJob.status === 'COMPLETED') {
      const { data: raRows } = await supabaseAdmin
        .from('review_analyses')
        .select('provider_id, model')
        .eq('analysis_job_id', liveJob.id);
      aiProvidersRecorded = Array.from(
        new Set((raRows ?? []).map((r) => `${r.provider_id}:${r.model}`)),
      );
    }

    const totalWorkerProcessed =
      (w1Metrics.workerStats?.processed ?? 0) + (w2Metrics.workerStats?.processed ?? 0);
    const totalActiveBrowsers =
      (w1Metrics.activeBrowserSessions ?? 0) + (w2Metrics.activeBrowserSessions ?? 0);

    const workerOk =
      liveJob.status === 'COMPLETED' &&
      sampleJob.status === 'COMPLETED' &&
      totalWorkerProcessed >= 2 &&
      totalActiveBrowsers === 0 &&
      aiProvidersRecorded.some((p) => p.includes('tokenrouter'));

    report.databaseAndQueue = {
      status:
        queueCounts.waiting === 0 && queueCounts.active === 0 && allApiLoad200
          ? 'PASSED'
          : 'PARTIAL',
      queueCountsAfterDrain: queueCounts,
      apiBurstRequests: loadResponses.length,
      apiBurstAll200: allApiLoad200,
      apiBurstDurationMs: apiLoadDurationMs,
    };

    report.concurrencyAndRecovery = {
      status: workerOk ? 'PASSED' : 'PARTIAL',
      workersSpawned: 2,
      liveJobStatus: liveJob.status,
      liveJobCollectedReviews: liveJob.collected_review_count,
      liveJobQualifiedReviews: liveJob.qualified_review_count,
      liveJobAiProvidersRecorded: aiProvidersRecorded,
      sampleJobStatus: sampleJob.status,
      worker1Metrics: w1Metrics,
      worker2Metrics: w2Metrics,
      apiHealthMetricsStatus: apiMetricsRes.status,
      apiHealthMetricsSample: apiMetricsRes.body?.metrics ?? null,
    };
  } finally {
    await stopProcess(worker1);
    await stopProcess(worker2);
    await stopProcess(apiProc);
  }
}

async function main() {
  const cleanupTracker = {
    jobIds: [],
    productIds: [],
    userIds: [],
  };

  const report = {
    generatedAt: new Date().toISOString(),
    overallStatus: 'PARTIAL',
    truthScoreVersion: 'v1.0.0',
    liveAiVerification: { status: 'UNVERIFIED' },
    marketplaceReliability: { status: 'UNVERIFIED' },
    browserProviders: {
      localChromium: { status: 'UNVERIFIED' },
      browserbaseCloud: { status: 'UNVERIFIED' },
    },
    databaseAndQueue: { status: 'UNVERIFIED' },
    concurrencyAndRecovery: { status: 'UNVERIFIED' },
    cleanupVerification: { status: 'UNVERIFIED' },
  };

  try {
    await runPhase1AiReliability(report);
    await runPhase2MarketplaceMatrix(report, cleanupTracker);
    await runPhase3BrowserbaseCheck(report);
    await runPhase4ConcurrentWorkersApiAndLoad(report, cleanupTracker);
  } finally {
    console.log('[Phase 5] Cleaning up isolated test records...');
    if (cleanupTracker.jobIds.length > 0) {
      await supabaseAdmin.from('analysis_jobs').delete().in('id', cleanupTracker.jobIds);
    }
    if (cleanupTracker.productIds.length > 0) {
      await supabaseAdmin.from('products').delete().in('id', cleanupTracker.productIds);
    }
    for (const uid of cleanupTracker.userIds) {
      await supabaseAdmin.auth.admin.deleteUser(uid).catch(() => undefined);
    }

    const [pRes, jRes, rRes, sRes] = await Promise.all([
      supabaseAdmin.from('products').select('id', { count: 'exact', head: true }),
      supabaseAdmin.from('analysis_jobs').select('id', { count: 'exact', head: true }),
      supabaseAdmin.from('reviews').select('id', { count: 'exact', head: true }),
      supabaseAdmin.from('truth_scores').select('id', { count: 'exact', head: true }),
    ]);

    const cleanZero =
      (pRes.count ?? 0) === 0 &&
      (jRes.count ?? 0) === 0 &&
      (rRes.count ?? 0) === 0 &&
      (sRes.count ?? 0) === 0;

    report.cleanupVerification = {
      status: cleanZero ? 'PASSED' : 'PARTIAL',
      remaining: {
        products: pRes.count ?? -1,
        analysisJobs: jRes.count ?? -1,
        reviews: rRes.count ?? -1,
        truthScores: sRes.count ?? -1,
      },
    };

    const requiredStatuses = [
      report.liveAiVerification.status,
      report.marketplaceReliability.status,
      report.browserProviders.localChromium.status,
      report.databaseAndQueue.status,
      report.concurrencyAndRecovery.status,
      report.cleanupVerification.status,
    ];
    if (requiredStatuses.includes('FAILED')) {
      report.overallStatus = 'FAILED';
    } else if (
      requiredStatuses.every((s) => s === 'PASSED') &&
      report.browserProviders.browserbaseCloud.status === 'PASSED'
    ) {
      report.overallStatus = 'PASSED';
    } else {
      report.overallStatus = 'PARTIAL';
    }

    writeFileSync(resolve(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

    const md = [
      '# ProductTruth AI — Release Readiness & AI Resilience V1 Report',
      '',
      `- **Generated**: ${report.generatedAt}`,
      `- **Overall Status**: **${report.overallStatus}**`,
      `- **Truth Score Version**: \`${report.truthScoreVersion}\``,
      '',
      `## 1. Live AI Verification — ${report.liveAiVerification.status}`,
      `- Model: \`${report.liveAiVerification.model ?? 'N/A'}\` @ \`${report.liveAiVerification.baseUrl ?? 'N/A'}\``,
      `- Sentiments Returned: ${report.liveAiVerification.sentimentsReturned ?? 0}/${report.liveAiVerification.reviewCount ?? 0} (Unique IDs: ${report.liveAiVerification.uniqueSentimentReviewIds ?? 0})`,
      `- Aspects Extracted: ${report.liveAiVerification.aspectsExtracted ?? 0} across ${report.liveAiVerification.aspectSummariesCount ?? 0} summaries`,
      `- Telemetry: requests=${report.liveAiVerification.telemetry?.requests ?? 0}, successes=${report.liveAiVerification.telemetry?.successes ?? 0}, retries=${report.liveAiVerification.telemetry?.retries ?? 0}, http429=${report.liveAiVerification.telemetry?.http429 ?? 0}, http5xx=${report.liveAiVerification.telemetry?.http5xx ?? 0}, timeouts=${report.liveAiVerification.telemetry?.timeouts ?? 0}, malformed=${report.liveAiVerification.telemetry?.malformed ?? 0}`,
      `- Latency: avg=${report.liveAiVerification.telemetry?.avgLatencyMs ?? 0}ms, p95=${report.liveAiVerification.telemetry?.p95LatencyMs ?? 0}ms`,
      `- Silent Mock Fallback Refused: \`${report.liveAiVerification.silentMockFallbackRefused}\``,
      '',
      `## 2. Marketplace Reliability — ${report.marketplaceReliability.status}`,
      `- Amazon: ${report.marketplaceReliability.amazonSucceededWithReviews ?? 0}/${report.marketplaceReliability.amazonTested ?? 0} returned reviews`,
      `- Flipkart: ${report.marketplaceReliability.flipkartSucceededWithReviews ?? 0}/${report.marketplaceReliability.flipkartTested ?? 0} returned reviews`,
      `- Zero Leaked Browsers: \`${report.marketplaceReliability.zeroLeakedBrowsers}\``,
      `- Repeat-Run Deduplication: \`${report.marketplaceReliability.deduplicationCheck?.status ?? 'UNVERIFIED'}\` (firstInserted=${report.marketplaceReliability.deduplicationCheck?.insertedFirst ?? 0}, secondDeduped=${report.marketplaceReliability.deduplicationCheck?.deduplicatedSecond ?? 0})`,
      '',
      '| Marketplace | Bucket | ID | Status | Reviews | Pages | Duration (ms) | Reason |',
      '|---|---|---|---|---|---|---|---|',
      ...(report.marketplaceReliability.products ?? []).map(
        (p) =>
          `| ${p.marketplace} | ${p.bucket} | ${p.externalId} | ${p.status} | ${p.collectedCount} | ${p.pagesProcessed ?? 0} | ${p.durationMs} | ${p.blockedReason ?? '-'} |`,
      ),
      '',
      `## 3. Browser Providers`,
      `- Local Chromium: **${report.browserProviders.localChromium.status}**`,
      `- Browserbase Cloud: **${report.browserProviders.browserbaseCloud.status}** — ${report.browserProviders.browserbaseCloud.reason}`,
      `- Missing Key Refuses Silent Local Fallback: \`${report.browserProviders.browserbaseCloud.missingKeyRefusesLocalFallback}\``,
      '',
      `## 4. Database & Queue — ${report.databaseAndQueue.status}`,
      `- API Concurrent Burst (${report.databaseAndQueue.apiBurstRequests ?? 0} reqs): all200=\`${report.databaseAndQueue.apiBurstAll200}\` (${report.databaseAndQueue.apiBurstDurationMs ?? 0}ms)`,
      `- BullMQ Drain: \`${JSON.stringify(report.databaseAndQueue.queueCountsAfterDrain ?? {})}\``,
      '',
      `## 5. Multi-Worker Concurrency & Standalone Pipeline — ${report.concurrencyAndRecovery.status}`,
      `- Live E2E Worker Job: status=\`${report.concurrencyAndRecovery.liveJobStatus}\`, reviews=${report.concurrencyAndRecovery.liveJobCollectedReviews ?? 0}, qualified=${report.concurrencyAndRecovery.liveJobQualifiedReviews ?? 0}`,
      `- AI Providers Recorded in Supabase \`review_analyses\`: \`${JSON.stringify(report.concurrencyAndRecovery.liveJobAiProvidersRecorded ?? [])}\``,
      `- Sample Worker Job: status=\`${report.concurrencyAndRecovery.sampleJobStatus}\``,
      '',
      `## 6. Scoped Cleanup Verification — ${report.cleanupVerification.status}`,
      `- Remaining rows: \`${JSON.stringify(report.cleanupVerification.remaining)}\``,
      '',
    ].join('\n');

    writeFileSync(resolve(OUT_DIR, 'report.md'), md, 'utf8');
  }

  console.log(`RELEASE_READINESS_STATUS=${report.overallStatus}`);
  if (report.overallStatus === 'FAILED') {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('verify-release-readiness failed:', err);
  process.exit(1);
});

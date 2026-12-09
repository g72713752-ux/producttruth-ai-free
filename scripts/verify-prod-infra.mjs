import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { hasLiveSupabaseConfig, loadConfig } from '../packages/config/dist/index.js';
import { MarketplaceResolver } from '../packages/scraping-contracts/dist/index.js';

const requireFromApi = createRequire(resolve(process.cwd(), 'apps/api/package.json'));
const { createClient } = requireFromApi('@supabase/supabase-js');
const { Queue, Worker } = requireFromApi('bullmq');
const Redis = requireFromApi('ioredis');

async function checkRedisLive(redisUrl) {
  const startedAt = Date.now();
  const report = {
    status: 'BLOCKED',
    reason: null,
    pingMs: null,
    enqueueDequeue: 'NOT_RUN',
    retryAndBackoff: 'NOT_RUN',
    permanentFailure: 'NOT_RUN',
    duplicateJobIdProtection: 'NOT_RUN',
    concurrentWorkers: 'NOT_RUN',
    workerRestartAndStalledRecovery: 'NOT_RUN',
    gracefulShutdown: 'NOT_RUN',
  };

  if (!redisUrl) {
    report.reason = 'REDIS_URL is not configured.';
    return report;
  }

  const probe = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    connectTimeout: 2000,
  });
  probe.on('error', () => {});

  try {
    await probe.connect();
    const pong = await probe.ping();
    report.pingMs = Date.now() - startedAt;
    if (pong !== 'PONG') {
      report.status = 'FAILED';
      report.reason = `Unexpected Redis PING response: ${pong}`;
      return report;
    }
  } catch (err) {
    report.status = 'BLOCKED';
    report.reason = `Redis instance unreachable (${err instanceof Error ? err.message : String(err)})`;
    probe.disconnect(false);
    return report;
  }
  probe.disconnect(false);

  const testQueueName = `producttruth-infra-verify-${randomUUID().slice(0, 8)}`;
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const queue = new Queue(testQueueName, { connection });
  let worker1 = null;
  let worker2 = null;

  try {
    const attemptLog = new Map();
    const concurrentHits = new Set();

    worker1 = new Worker(
      testQueueName,
      async (job) => {
        concurrentHits.add('w1');
        const count = (attemptLog.get(job.id) ?? 0) + 1;
        attemptLog.set(job.id, count);
        if (job.name === 'concurrent-work') {
          await new Promise((r) => setTimeout(r, 120));
        }
        if (job.name === 'transient-fail' && count < 2) {
          throw new Error('Simulated transient infrastructure error');
        }
        if (job.name === 'permanent-fail') {
          throw new Error('Simulated permanent failure');
        }
        return { ok: true, attempt: count };
      },
      { connection, concurrency: 2 },
    );

    worker2 = new Worker(
      testQueueName,
      async (job) => {
        concurrentHits.add('w2');
        const count = (attemptLog.get(job.id) ?? 0) + 1;
        attemptLog.set(job.id, count);
        if (job.name === 'concurrent-work') {
          await new Promise((r) => setTimeout(r, 120));
        }
        if (job.name === 'transient-fail' && count < 2) {
          throw new Error('Simulated transient infrastructure error');
        }
        if (job.name === 'permanent-fail') {
          throw new Error('Simulated permanent failure');
        }
        return { ok: true, attempt: count };
      },
      { connection, concurrency: 2 },
    );

    await Promise.all([worker1.waitUntilReady(), worker2.waitUntilReady()]);

    const okJob = await queue.add('ok-job', { probe: true }, { jobId: `ok-${randomUUID()}` });
    const dupJob = await queue.add('ok-job', { probe: true }, { jobId: okJob.id });
    report.duplicateJobIdProtection = dupJob.id === okJob.id ? 'PASSED' : 'FAILED';

    await queue.add(
      'transient-fail',
      { probe: true },
      { attempts: 3, backoff: { type: 'exponential', delay: 200 } },
    );
    await queue.add(
      'permanent-fail',
      { probe: true },
      { attempts: 2, backoff: { type: 'fixed', delay: 100 } },
    );
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => queue.add('concurrent-work', { idx: i })),
    );

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const counts = await queue.getJobCounts(
        'completed',
        'failed',
        'waiting',
        'active',
        'delayed',
      );
      if (counts.completed >= 8 && counts.failed >= 1) {
        report.enqueueDequeue = 'PASSED';
        report.retryAndBackoff = 'PASSED';
        report.permanentFailure = 'PASSED';
        report.concurrentWorkers = concurrentHits.size >= 2 ? 'PASSED' : 'FAILED';
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    // Stalled job & worker crash/restart recovery test on isolated queue
    const stalledQueueName = `producttruth-stalled-verify-${randomUUID().slice(0, 8)}`;
    const stalledQueue = new Queue(stalledQueueName, { connection });
    let recoveryWorker = null;
    try {
      const crashChild = spawn(
        process.execPath,
        [
          '-e',
          `const { createRequire } = require('node:module');
           const { Worker } = createRequire(${JSON.stringify(resolve(process.cwd(), 'apps/api/package.json'))})('bullmq');
           const w = new Worker(${JSON.stringify(stalledQueueName)}, async () => {
             process.stdout.write('LOCKED\\n');
             await new Promise((r) => setTimeout(r, 60000));
           }, { connection: { url: process.env.REDIS_URL, maxRetriesPerRequest: null }, lockDuration: 1200, stalledInterval: 800 });`,
        ],
        { env: { ...process.env, REDIS_URL: redisUrl }, stdio: ['ignore', 'pipe', 'pipe'] },
      );

      await new Promise((resolveLocked, rejectLocked) => {
        const timer = setTimeout(() => rejectLocked(new Error('Crash worker timeout')), 8000);
        crashChild.stdout.on('data', (chunk) => {
          if (chunk.toString().includes('LOCKED')) {
            clearTimeout(timer);
            resolveLocked();
          }
        });
        void stalledQueue.add('stalled-job', { probe: 'crash-restart' }, { attempts: 3 });
      });

      // Simulate abrupt worker process termination mid-job
      crashChild.kill('SIGKILL');
      let stalledEventSeen = false;
      let recoveredCompleted = false;
      recoveryWorker = new Worker(stalledQueueName, async () => ({ recovered: true }), {
        connection,
        lockDuration: 1200,
        stalledInterval: 500,
        maxStalledCount: 2,
      });
      recoveryWorker.on('stalled', () => {
        stalledEventSeen = true;
      });
      recoveryWorker.on('completed', () => {
        recoveredCompleted = true;
      });

      const stallDeadline = Date.now() + 25000;
      while (Date.now() < stallDeadline && !recoveredCompleted) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!recoveredCompleted) {
        const sc = await stalledQueue.getJobCounts(
          'completed',
          'failed',
          'waiting',
          'active',
          'delayed',
        );
        process.stdout.write(
          `STALL_DIAG=${JSON.stringify({ stalledEventSeen, recoveredCompleted, counts: sc })}\n`,
        );
      }
      report.workerRestartAndStalledRecovery =
        recoveredCompleted && stalledEventSeen
          ? 'PASSED'
          : recoveredCompleted
            ? 'PARTIAL'
            : 'FAILED';
    } finally {
      await recoveryWorker?.close();
      await stalledQueue.obliterate({ force: true }).catch(() => undefined);
      await stalledQueue.close();
    }

    report.status =
      report.enqueueDequeue === 'PASSED' &&
      report.retryAndBackoff === 'PASSED' &&
      report.permanentFailure === 'PASSED' &&
      report.duplicateJobIdProtection === 'PASSED' &&
      report.concurrentWorkers === 'PASSED' &&
      report.workerRestartAndStalledRecovery === 'PASSED'
        ? 'PASSED'
        : 'FAILED';
  } finally {
    await worker1?.close();
    await worker2?.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    report.gracefulShutdown = 'PASSED';
  }

  return report;
}

async function checkSupabaseLive(config) {
  const report = {
    status: 'BLOCKED',
    reason: null,
    connectivity: 'NOT_RUN',
    tablesVerified: 0,
    crudAndReadback: 'NOT_RUN',
    reviewDeduplication: 'NOT_RUN',
    scopedCleanup: 'NOT_RUN',
  };

  if (!hasLiveSupabaseConfig(config)) {
    report.reason =
      'SUPABASE_SECRET_KEY is not configured in .env (SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are set).';
    return report;
  }

  const client = createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { SupabasePersistenceRepository } = requireFromApi(
    resolve(process.cwd(), 'apps/api/dist/common/supabase-persistence.repository.js'),
  );
  const repo = new SupabasePersistenceRepository(client);
  const testProductId = randomUUID();
  const testListingId = randomUUID();

  try {
    const requiredTables = [
      'products',
      'product_listings',
      'analysis_jobs',
      'scraping_jobs',
      'scraping_runs',
      'browser_sessions',
      'browser_runs',
      'scraping_page_checkpoints',
      'reviews',
      'review_analyses',
      'truth_scores',
      'score_snapshots',
    ];
    for (const table of requiredTables) {
      const { error } = await client.from(table).select('id').limit(1);
      if (error) {
        report.status = 'FAILED';
        report.reason = `Table probe failed for "${table}": ${error.message}`;
        return report;
      }
      report.tablesVerified++;
    }
    report.connectivity = 'PASSED';

    const now = new Date().toISOString();
    const { product, listing } = await repo.upsertProductAndListing({
      product: {
        id: testProductId,
        name: 'ProductTruth Infra Verify Product',
        brand: 'VerifyBrand',
        category: 'electronics',
        description: null,
        image_url: null,
        created_at: now,
        updated_at: now,
      },
      listing: {
        id: testListingId,
        product_id: testProductId,
        marketplace: 'amazon',
        external_product_id: `VERIFY_${testProductId.slice(0, 8)}`,
        canonical_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        country_code: 'IN',
        currency: 'INR',
        last_scraped_at: null,
        created_at: now,
      },
    });
    const readBack = await repo.getProduct(product.id);
    if (!readBack || readBack.id !== testProductId || readBack.brand !== 'VerifyBrand') {
      throw new Error('Product CRUD read-back mismatch');
    }
    report.crudAndReadback = 'PASSED';

    // Deduplication check on source_review_id and content_hash
    const r1 = randomUUID();
    const r2 = randomUUID();
    const firstBatch = await repo.upsertReviewsIdempotently(listing.id, [
      {
        id: r1,
        product_listing_id: listing.id,
        source_review_id: 'VERIFY_SRC_1',
        rating: 5,
        rating_scale: 5,
        title: 'Solid build',
        review_text: 'Works cleanly across calls.',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 2,
        variant: null,
        source_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        content_hash: 'hash_verify_1',
        raw_dataset_file_id: null,
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
      {
        id: r2,
        product_listing_id: listing.id,
        source_review_id: null,
        rating: 4,
        rating_scale: 5,
        title: 'Decent',
        review_text: 'Good battery endurance.',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 0,
        variant: null,
        source_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        content_hash: 'hash_verify_2',
        raw_dataset_file_id: null,
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
    ]);
    const dupBatch = await repo.upsertReviewsIdempotently(listing.id, [
      {
        id: randomUUID(),
        product_listing_id: listing.id,
        source_review_id: 'VERIFY_SRC_1',
        rating: 5,
        rating_scale: 5,
        title: 'Solid build',
        review_text: 'Works cleanly across calls.',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 2,
        variant: null,
        source_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        content_hash: 'different_hash',
        raw_dataset_file_id: null,
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
      {
        id: randomUUID(),
        product_listing_id: listing.id,
        source_review_id: 'VERIFY_SRC_NEW',
        rating: 4,
        rating_scale: 5,
        title: 'Decent',
        review_text: 'Good battery endurance.',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 0,
        variant: null,
        source_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        content_hash: 'hash_verify_2',
        raw_dataset_file_id: null,
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
    ]);
    const { data: persistedReviews } = await client
      .from('reviews')
      .select('id')
      .eq('product_listing_id', listing.id);
    if (
      firstBatch.insertedCount !== 2 ||
      dupBatch.insertedCount !== 0 ||
      dupBatch.deduplicatedCount !== 2 ||
      (persistedReviews ?? []).length !== 2
    ) {
      throw new Error('Review deduplication check failed');
    }
    report.reviewDeduplication = 'PASSED';

    await repo.deleteIsolatedTestRecords({ productIds: [testProductId] });
    const afterCleanup = await repo.getProduct(testProductId);
    if (afterCleanup !== null) {
      throw new Error('Scoped cleanup left test product behind');
    }
    report.scopedCleanup = 'PASSED';
    report.status = 'PASSED';
  } catch (err) {
    report.status = report.connectivity === 'PASSED' ? 'FAILED' : 'BLOCKED';
    report.reason = err instanceof Error ? err.message : String(err);
    await repo.deleteIsolatedTestRecords({ productIds: [testProductId] }).catch(() => undefined);
  }

  return report;
}

async function checkFullPipelineLive(config) {
  const report = {
    status: 'BLOCKED',
    reason: null,
    runs: [],
  };
  if (!hasLiveSupabaseConfig(config) || !config.REDIS_URL) {
    report.reason = 'Requires live SUPABASE_SECRET_KEY and REDIS_URL to execute full E2E pipeline.';
    return report;
  }

  const prevEnv = { ...process.env };
  process.env.PERSISTENCE_MODE = 'supabase';
  process.env.QUEUE_MODE = 'bullmq';
  process.env.SCRAPING_PROVIDER = 'stagehand';
  process.env.STAGEHAND_ENABLED = 'true';
  process.env.STAGEHAND_BROWSER_PROVIDER = 'local';
  process.env.STAGEHAND_HEADLESS = 'true';
  if (config.OPENAI_API_KEY) {
    process.env.AI_PROVIDER = 'tokenrouter';
    process.env.AI_MODEL = config.AI_MODEL || 'deepseek/deepseek-v4.1-flash-1017-free';
  }

  const { DataStoreService } = requireFromApi(
    resolve(process.cwd(), 'apps/api/dist/common/data-store.service.js'),
  );
  const { BudgetQuotaService } = requireFromApi(
    resolve(process.cwd(), 'apps/api/dist/scraping/budget-quota.service.js'),
  );
  const { PipelineRunnerService } = requireFromApi(
    resolve(process.cwd(), 'apps/api/dist/jobs/pipeline-runner.service.js'),
  );

  const store = new DataStoreService();
  const repo = store.requireSupabaseRepo();
  const client = store.supabaseAdmin;
  const budget = new BudgetQuotaService(store);
  const runner = new PipelineRunnerService(store, budget);

  const createdUserIds = [];
  const createdProductIds = [];
  const createdJobIds = [];
  const e2eQueueName = `producttruth-e2e-${randomUUID().slice(0, 8)}`;
  const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null };
  const e2eQueue = new Queue(e2eQueueName, { connection });
  let e2eWorker = null;

  try {
    const email = `verify-e2e-${randomUUID().slice(0, 8)}@producttruth.test`;
    const { data: userRes, error: userErr } = await client.auth.admin.createUser({
      email,
      password: `Verify-${randomUUID()}!9a`,
      email_confirm: true,
    });
    if (userErr || !userRes?.user?.id) {
      throw new Error(`Failed creating isolated test user: ${userErr?.message ?? 'unknown'}`);
    }
    const userId = userRes.user.id;
    createdUserIds.push(userId);

    e2eWorker = new Worker(
      e2eQueueName,
      async (job) => {
        await runner.executeJobPipeline(job.data.analysisJobId);
        return { completed: true };
      },
      { connection, concurrency: 1 },
    );
    await e2eWorker.waitUntilReady();

    const targets = [
      {
        label: 'amazon-live',
        url: 'https://www.amazon.in/dp/B0BS1RT9S2',
        reviewLimit: 5,
      },
      {
        label: 'flipkart-live',
        url: 'https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
        reviewLimit: 5,
      },
      {
        label: 'amazon-repeat-dedup',
        url: 'https://www.amazon.in/dp/B0BS1RT9S2',
        reviewLimit: 5,
      },
    ];

    for (const target of targets) {
      const resolved = MarketplaceResolver.resolve(target.url);
      const now = new Date().toISOString();
      const prodId = randomUUID();
      const listId = randomUUID();
      const { product, listing, created } = await repo.upsertProductAndListing({
        product: {
          id: prodId,
          name: `${resolved.marketplace.toUpperCase()} Product ${resolved.externalProductId}`,
          brand: null,
          category: 'electronics',
          description: null,
          image_url: null,
          created_at: now,
          updated_at: now,
        },
        listing: {
          id: listId,
          product_id: prodId,
          marketplace: resolved.marketplace,
          external_product_id: resolved.externalProductId,
          canonical_url: resolved.canonicalUrl,
          country_code: resolved.countryCode,
          currency: resolved.currency,
          last_scraped_at: null,
          created_at: now,
        },
      });
      if (created) createdProductIds.push(product.id);

      const jobRow = await repo.createAnalysisJob({
        id: randomUUID(),
        user_id: userId,
        product_listing_id: listing.id,
        status: 'QUEUED',
        progress: 0,
        mode: 'standard',
        requested_review_limit: target.reviewLimit,
        collected_review_count: 0,
        qualified_review_count: 0,
        rejected_review_count: 0,
        error_code: null,
        error_message: null,
        idempotency_key: `e2e-${target.label}-${randomUUID()}`,
        pipeline_version: 'v1.0.0',
        started_at: null,
        completed_at: null,
        created_at: now,
      });
      createdJobIds.push(jobRow.id);

      await e2eQueue.add('execute-analysis', { analysisJobId: jobRow.id }, { jobId: jobRow.id });

      const deadline = Date.now() + 240000;
      let finalJob = await repo.getAnalysisJob(jobRow.id);
      while (
        finalJob &&
        finalJob.status !== 'COMPLETED' &&
        finalJob.status !== 'PARTIAL' &&
        finalJob.status !== 'FAILED' &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 500));
        finalJob = await repo.getAnalysisJob(jobRow.id);
      }

      const { data: reviewRows } = await client
        .from('reviews')
        .select('id')
        .eq('product_listing_id', listing.id);
      const { data: scoreRows } = await client
        .from('truth_scores')
        .select('score_version, truth_score, eligibility')
        .eq('analysis_job_id', jobRow.id);
      const { data: sjRows } = await client
        .from('scraping_jobs')
        .select('id, browser_provider')
        .eq('analysis_job_id', jobRow.id);

      report.runs.push({
        label: target.label,
        status: finalJob?.status ?? 'UNKNOWN',
        collectedReviewCount: finalJob?.collected_review_count ?? 0,
        persistedListingReviewCount: (reviewRows ?? []).length,
        truthScoreVersion: scoreRows?.[0]?.score_version ?? null,
        scrapingJobBrowserProvider: sjRows?.[0]?.browser_provider ?? null,
      });
    }

    const stagehandMod = await runner.getStagehandModule();
    report.activeBrowsersAfter = stagehandMod.resourceManager.activeCount;
    report.status =
      report.runs.every((r) => r.status === 'COMPLETED' || r.status === 'PARTIAL') &&
      report.activeBrowsersAfter === 0
        ? 'PASSED'
        : 'FAILED';
  } catch (err) {
    report.status = 'FAILED';
    report.reason = err instanceof Error ? err.message : String(err);
  } finally {
    await e2eWorker?.close();
    await e2eQueue.obliterate({ force: true }).catch(() => undefined);
    await e2eQueue.close();
    await runner.onModuleDestroy();
    await repo
      .deleteIsolatedTestRecords({ analysisJobIds: createdJobIds, productIds: createdProductIds })
      .catch(() => undefined);
    for (const uid of createdUserIds) {
      await client.auth.admin.deleteUser(uid).catch(() => undefined);
    }
    Object.assign(process.env, prevEnv);
  }

  return report;
}

const config = loadConfig();
const supabaseResult = await checkSupabaseLive(config);
const redisResult = await checkRedisLive(config.REDIS_URL);
const fullPipelineResult = await checkFullPipelineLive(config);
const overallStatus =
  supabaseResult.status === 'PASSED' &&
  redisResult.status === 'PASSED' &&
  fullPipelineResult.status === 'PASSED'
    ? 'PASSED'
    : supabaseResult.status === 'FAILED' ||
        redisResult.status === 'FAILED' ||
        fullPipelineResult.status === 'FAILED'
      ? 'FAILED'
      : 'BLOCKED';

const outDir = resolve(process.cwd(), 'artifacts/infra-verification');
mkdirSync(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  overallStatus,
  supabase: supabaseResult,
  redis: redisResult,
  fullPipeline: fullPipelineResult,
};
writeFileSync(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

const mdLines = [
  '# ProductTruth AI — Production Infrastructure Verification Report',
  '',
  `- **Generated**: ${report.generatedAt}`,
  `- **Overall Status**: **${report.overallStatus}**`,
  '',
  '## 1. Supabase PostgreSQL (`producttruth-v1`)',
  `- Status: **${supabaseResult.status}**`,
  ...(supabaseResult.reason ? [`- Reason: ${supabaseResult.reason}`] : []),
  `- Connectivity: \`${supabaseResult.connectivity}\` (${supabaseResult.tablesVerified}/12 core tables probed)`,
  `- CRUD & Read-back: \`${supabaseResult.crudAndReadback}\``,
  `- Review Deduplication (\`source_review_id\` + \`content_hash\`): \`${supabaseResult.reviewDeduplication}\``,
  `- Scoped Test Cleanup: \`${supabaseResult.scopedCleanup}\``,
  '',
  '## 2. Redis & BullMQ (Upstash TLS)',
  `- Status: **${redisResult.status}**`,
  `- PING Latency: \`${redisResult.pingMs ?? 'n/a'} ms\``,
  `- Enqueue / Dequeue: \`${redisResult.enqueueDequeue}\``,
  `- Retry & Exponential Backoff: \`${redisResult.retryAndBackoff}\``,
  `- Permanent Failure (DLQ): \`${redisResult.permanentFailure}\``,
  `- Duplicate \`jobId\` Protection: \`${redisResult.duplicateJobIdProtection}\``,
  `- Concurrent Workers: \`${redisResult.concurrentWorkers}\``,
  `- Worker Crash (\`SIGKILL\`) & Stalled Recovery: \`${redisResult.workerRestartAndStalledRecovery}\``,
  `- Graceful Shutdown: \`${redisResult.gracefulShutdown}\``,
  '',
  '## 3. End-to-End Pipeline (Stagehand -> DeepSeek -> Supabase -> BullMQ)',
  `- Status: **${fullPipelineResult.status}**`,
  ...(fullPipelineResult.reason ? [`- Reason: ${fullPipelineResult.reason}`] : []),
  ...fullPipelineResult.runs.map(
    (r) =>
      `- \`${r.label}\`: status=\`${r.status}\`, collected=\`${r.collectedReviewCount}\`, listingTotal=\`${r.persistedListingReviewCount}\`, truthScoreVersion=\`${r.truthScoreVersion}\``,
  ),
  '',
];
writeFileSync(resolve(outDir, 'report.md'), mdLines.join('\n'), 'utf8');

process.stdout.write(`INFRA_VERIFICATION_STATUS=${overallStatus}\n`);
process.stdout.write(`REPORT_JSON=${resolve(outDir, 'report.json')}\n`);
process.stdout.write(`REPORT_MD=${resolve(outDir, 'report.md')}\n`);

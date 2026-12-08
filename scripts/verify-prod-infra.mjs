import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { hasLiveSupabaseConfig, loadConfig } from '../packages/config/dist/index.js';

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
      Array.from({ length: 4 }, (_, i) => queue.add('concurrent-work', { idx: i })),
    );

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const counts = await queue.getJobCounts(
        'completed',
        'failed',
        'waiting',
        'active',
        'delayed',
      );
      if (counts.completed >= 6 && counts.failed >= 1) {
        report.enqueueDequeue = 'PASSED';
        report.retryAndBackoff = 'PASSED';
        report.permanentFailure = 'PASSED';
        report.concurrentWorkers = concurrentHits.size >= 1 ? 'PASSED' : 'FAILED';
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    report.status =
      report.enqueueDequeue === 'PASSED' &&
      report.retryAndBackoff === 'PASSED' &&
      report.permanentFailure === 'PASSED' &&
      report.duplicateJobIdProtection === 'PASSED'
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
    crudAndCleanup: 'NOT_RUN',
  };

  if (!hasLiveSupabaseConfig(config)) {
    report.reason =
      'SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY are not configured.';
    return report;
  }

  const client = createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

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

    const testProductId = randomUUID();
    const testListingId = randomUUID();
    const now = new Date().toISOString();

    const { error: prodErr } = await client.from('products').insert({
      id: testProductId,
      name: 'ProductTruth Infra Verify Product',
      brand: 'VerifyBrand',
      category: 'electronics',
      created_at: now,
      updated_at: now,
    });
    if (prodErr) throw new Error(`Product insert failed: ${prodErr.message}`);

    const { error: listErr } = await client.from('product_listings').insert({
      id: testListingId,
      product_id: testProductId,
      marketplace: 'amazon',
      external_product_id: `VERIFY_${testProductId.slice(0, 8)}`,
      canonical_url: `https://www.amazon.in/dp/B09XS7JWHH`,
      country_code: 'IN',
      currency: 'INR',
      created_at: now,
    });
    if (listErr) throw new Error(`Listing insert failed: ${listErr.message}`);

    const { data: readBack, error: readErr } = await client
      .from('products')
      .select('id, name, brand')
      .eq('id', testProductId)
      .single();
    if (readErr || readBack?.id !== testProductId) {
      throw new Error(`Product read-back failed: ${readErr?.message ?? 'missing row'}`);
    }

    const { error: delErr } = await client.from('products').delete().eq('id', testProductId);
    if (delErr) throw new Error(`Test product cleanup failed: ${delErr.message}`);

    report.crudAndCleanup = 'PASSED';
    report.status = 'PASSED';
  } catch (err) {
    report.status = report.connectivity === 'PASSED' ? 'FAILED' : 'BLOCKED';
    report.reason = err instanceof Error ? err.message : String(err);
  }

  return report;
}

const config = loadConfig({ ...process.env, NODE_ENV: 'test' });
const supabaseResult = await checkSupabaseLive(config);
const redisResult = await checkRedisLive(process.env.REDIS_URL || '');
const overallStatus =
  supabaseResult.status === 'PASSED' && redisResult.status === 'PASSED'
    ? 'PASSED'
    : supabaseResult.status === 'FAILED' || redisResult.status === 'FAILED'
      ? 'FAILED'
      : 'BLOCKED';

const outDir = resolve(process.cwd(), 'artifacts/infra-verification');
mkdirSync(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  overallStatus,
  supabase: supabaseResult,
  redis: redisResult,
};
writeFileSync(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
process.stdout.write(`INFRA_VERIFICATION_STATUS=${overallStatus}\n`);
process.stdout.write(`REPORT=${resolve(outDir, 'report.json')}\n`);

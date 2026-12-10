import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { ObservabilityMetricsRegistry } from '../packages/logger/dist/index.js';
import {
  buildMem0Config,
  Mem0ScrapingService,
  OfficialMem0SdkClient,
} from '../apps/worker/dist/stagehand/index.js';

const requireFromApi = createRequire(resolve(process.cwd(), 'apps/api/package.json'));
const { createClient } = requireFromApi('@supabase/supabase-js');
const { Queue } = requireFromApi('bullmq');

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

const gitBranch = execSync('git branch --show-current', { encoding: 'utf8' }).trim();
const gitCommit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();

async function checkSupabaseMem0Schema() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    return { status: 'BLOCKED', reason: 'SUPABASE_URL / SUPABASE_SECRET_KEY missing.' };
  }
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [memRes, candRes, evtRes] = await Promise.all([
    client.from('memories').select('id').limit(1),
    client.from('scraping_memory_candidates').select('id').limit(1),
    client.from('scraping_memory_events').select('id').limit(1),
  ]);
  const schemaReady = !memRes.error && !candRes.error && !evtRes.error;
  return {
    status: schemaReady ? 'PASSED' : 'BLOCKED',
    schemaReady,
    tables: {
      memories: memRes.error ? memRes.error.message : 'ready',
      scraping_memory_candidates: candRes.error ? candRes.error.message : 'ready',
      scraping_memory_events: evtRes.error ? evtRes.error.message : 'ready',
    },
    ...(schemaReady
      ? {}
      : {
          reason:
            'Migration 20261210000006_mem0_scraping_memory.sql is written in repo but not yet applied to remote Supabase DB.',
        }),
  };
}

async function checkRedisQueueStatus() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return { status: 'BLOCKED', reason: 'REDIS_URL missing.' };
  const q = new Queue('scraping-memory-update', {
    connection: { url: redisUrl, maxRetriesPerRequest: null },
  });
  try {
    const counts = await q.getJobCounts('waiting', 'active', 'delayed', 'failed');
    return { status: 'PASSED', queueName: 'scraping-memory-update', counts };
  } catch (err) {
    return { status: 'FAILED', error: err instanceof Error ? err.message : String(err) };
  } finally {
    await q.close();
  }
}

async function main() {
  const supabaseSchema = await checkSupabaseMem0Schema();
  const redisStatus = await checkRedisQueueStatus();

  const metrics = new ObservabilityMetricsRegistry('verify-mem0-integration');
  const appConfig = loadConfig({
    ...process.env,
    MEM0_ENABLED: 'true',
    MEM0_MODE: 'oss',
    MEM0_VECTOR_STORE: supabaseSchema.schemaReady ? 'supabase' : 'memory',
    MEM0_HISTORY_STORE: supabaseSchema.schemaReady ? 'supabase' : 'memory',
    MEM0_LLM_PROVIDER: 'tokenrouter',
    MEM0_LLM_MODEL: process.env.AI_MODEL || 'deepseek/deepseek-v4.1-flash-1017-free',
    MEM0_LLM_BASE_URL: process.env.OPENAI_BASE_URL || 'https://api.tokenrouter.com/v1',
    MEM0_EMBEDDER_PROVIDER: 'fastembed',
    MEM0_EMBEDDER_MODEL: 'fast-bge-small-en-v1.5',
    MEM0_EMBEDDING_DIMS: '384',
    MEM0_MEMORY_PROMOTION_ENABLED: 'true',
    MEM0_MIN_PROMOTION_CONFIDENCE: '0.7',
    MEM0_MIN_SUCCESS_COUNT: '2',
  });

  const rtConfig = buildMem0Config(appConfig);
  const sdkClient = new OfficialMem0SdkClient(rtConfig);
  const service = new Mem0ScrapingService({
    appConfig,
    metrics,
    customClient: sdkClient,
  });

  let inferWriteMs = 0;
  let inferAddedCount = 0;
  let inferError = null;
  const createdIds = [];

  // 1. Live Mem0 + TokenRouter DeepSeek + FastEmbed neural embedding test (infer: true)
  try {
    const t0 = Date.now();
    const res = await sdkClient.add(
      'On Amazon India product pages, customer review cards match div[id^="customer_review-"] or [data-hook="review"] with title [data-hook="review-title"].',
      {
        agentId: 'producttruth:scraping:amazon:REVIEW_PAGE',
        metadata: {
          app: 'producttruth',
          marketplace: 'amazon',
          pageType: 'REVIEW_PAGE',
          memoryType: 'selector',
          fieldName: 'reviewCard',
          selector: 'div[id^="customer_review-"]',
          verificationStatus: 'VERIFIED',
          confidence: 0.85,
          sourceRunId: 'verify-mem0-int-1',
        },
        infer: true,
      },
    );
    inferWriteMs = Date.now() - t0;
    inferAddedCount = res.results.length;
    for (const r of res.results) createdIds.push(r.id);
  } catch (err) {
    inferError = err instanceof Error ? err.message : String(err);
  }

  // 2. Direct structured candidate write + semantic retrieval + marketplace isolation check
  const w0 = Date.now();
  const amzWrite = await service.writer.writeMemoryCandidate(
    {
      marketplace: 'amazon',
      pageType: 'REVIEW_PAGE',
      memoryType: 'selector',
      fieldName: 'reviewBody',
      selector: '[data-hook="review-body"]',
      title: 'Amazon review body selector',
      description: 'Extracts full Amazon review text consistently across pages.',
      evidence: ['verify:live-sdk'],
      sourceRunId: 'verify-mem0-int-2',
      initialStatus: 'ACTIVE',
      confidence: 0.9,
    },
    { infer: false },
  );
  if (amzWrite.memoryId) createdIds.push(amzWrite.memoryId);

  const fkWrite = await service.writer.writeMemoryCandidate(
    {
      marketplace: 'flipkart',
      pageType: 'REVIEW_PAGE',
      memoryType: 'selector',
      fieldName: 'reviewBody',
      selector: 'div.ZmyHeo',
      title: 'Flipkart review body selector',
      description: 'Extracts Flipkart review body text consistently.',
      evidence: ['verify:live-sdk'],
      sourceRunId: 'verify-mem0-int-3',
      initialStatus: 'ACTIVE',
      confidence: 0.9,
    },
    { infer: false },
  );
  if (fkWrite.memoryId) createdIds.push(fkWrite.memoryId);
  const directWriteMs = Date.now() - w0;

  const s0 = Date.now();
  const amzCtx = await service.retrieveExtractionContext({
    marketplace: 'amazon',
    pageType: 'REVIEW_PAGE',
    fields: ['reviewCard', 'reviewBody'],
  });
  const searchMs = Date.now() - s0;

  const isolatedFromFlipkart =
    amzCtx.selectorHints.some(
      (h) => h.marketplace === 'flipkart' || h.selector === 'div.ZmyHeo',
    ) === false;

  // Cleanup any vectors inserted during verification cleanly
  for (const id of createdIds) {
    await sdkClient.delete(id).catch(() => undefined);
  }

  const liveMem0SdkPassed =
    Boolean(amzWrite.memoryId) &&
    Boolean(fkWrite.memoryId) &&
    amzCtx.mem0Available &&
    amzCtx.selectorHints.length >= 1 &&
    isolatedFromFlipkart;

  const report = {
    generatedAt: new Date().toISOString(),
    branch: gitBranch,
    commit: gitCommit,
    environment: appConfig.APP_ENV,
    mem0Version: 'mem0ai@3.3.1 (mem0ai/oss)',
    browserProvider: 'local (Stagehand V4 Chromium)',
    llmProvider: `${rtConfig.llmProvider} (${rtConfig.llmModel})`,
    embedderProvider: `${rtConfig.embedderProvider} (${rtConfig.embedderModel}, ${rtConfig.embeddingDims}d)`,
    vectorStoreActive: rtConfig.vectorStore,
    statuses: {
      mem0SdkOss: liveMem0SdkPassed ? 'PASSED' : 'FAILED',
      tokenRouterMem0InferWrite: inferError ? 'FAILED' : inferAddedCount > 0 ? 'PASSED' : 'PARTIAL',
      fastEmbedNeuralEmbeddings: liveMem0SdkPassed ? 'PASSED' : 'FAILED',
      marketplaceIsolation: isolatedFromFlipkart ? 'PASSED' : 'FAILED',
      supabasePgvectorSchema: supabaseSchema.status,
      redisBullmqQueue: redisStatus.status,
    },
    measurements: {
      inferWriteLatencyMs: inferWriteMs,
      inferMemoriesCreated: inferAddedCount,
      inferError,
      directWriteLatencyMs: directWriteMs,
      semanticSearchLatencyMs: searchMs,
      amazonHintsRetrieved: amzCtx.selectorHints.length,
      isolatedFromFlipkart,
    },
    supabaseSchemaDetails: supabaseSchema,
    redisQueueDetails: redisStatus,
    metricsSnapshot: metrics.snapshot(),
  };

  writeFileSync(resolve(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  const md = [
    '# ProductTruth AI — Mem0 Integration Verification Report',
    '',
    `- **Generated**: ${report.generatedAt}`,
    `- **Branch / Commit**: \`${report.branch}\` @ \`${report.commit}\``,
    `- **Mem0 Implementation**: \`${report.mem0Version}\``,
    `- **Browser Provider**: \`${report.browserProvider}\``,
    `- **LLM Provider**: \`${report.llmProvider}\``,
    `- **Embedder Provider**: \`${report.embedderProvider}\``,
    `- **Vector Store Used**: \`${report.vectorStoreActive}\``,
    '',
    '## Statuses',
    ...Object.entries(report.statuses).map(([k, v]) => `- \`${k}\`: **${v}**`),
    '',
    '## Latency & Functional Measurements',
    `- TokenRouter + Mem0 \`infer: true\` extraction latency: \`${inferWriteMs}ms\` (created=${inferAddedCount}, error=${inferError ?? 'none'})`,
    `- FastEmbed + Mem0 structured write latency: \`${directWriteMs}ms\``,
    `- Semantic search latency: \`${searchMs}ms\` (hints retrieved=${amzCtx.selectorHints.length}, marketplace isolated=\`${isolatedFromFlipkart}\`)`,
    `- Supabase pgvector schema ready: \`${Boolean(supabaseSchema.schemaReady)}\` (${supabaseSchema.reason ?? 'all tables active'})`,
    `- Redis BullMQ \`scraping-memory-update\` status: **${redisStatus.status}**`,
    '',
  ].join('\n');
  writeFileSync(resolve(OUT_DIR, 'report.md'), md, 'utf8');

  console.log('MEM0_INTEGRATION_REPORT_WRITTEN', report.statuses);
}

main().catch((err) => {
  console.error('verify-mem0-integration failed:', err);
  process.exit(1);
});

import http from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { UnrecoverableError, type Job } from 'bullmq';
import { z } from 'zod';
import { hasLiveSupabaseConfig, loadConfig, type AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { createLogger, getMetricsRegistry, type StructuredLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import {
  executeAnalysisPipeline,
  isNonRetryablePipelineError,
  SupabasePipelineBackend,
} from './pipeline/index.js';
import {
  createBullMQWorkerRuntime,
  DEFAULT_BULLMQ_JOB_OPTIONS,
  pingWorkerRedis,
  validateWorkerRedisUrl,
  type WorkerRuntime,
} from './queues/worker-runtime.js';
import { createStagehandModule, type StagehandModuleContext } from './stagehand/index.js';

export {
  createBullMQWorkerRuntime,
  DEFAULT_BULLMQ_JOB_OPTIONS,
  pingWorkerRedis,
  validateWorkerRedisUrl,
  type WorkerRuntime,
};

export const AnalysisJobPayloadSchema = z.object({
  analysisJobId: z.string().uuid(),
});

export const DirectScrapePayloadSchema = z.object({
  marketplace: z.enum(['amazon', 'flipkart']),
  countryCode: z.string().min(2).max(5).optional(),
  productExternalId: z.string().min(1),
  canonicalUrl: z.string().url(),
  maxReviews: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export function createStandaloneWorkerSupabaseBackend(config: AppConfig): SupabasePipelineBackend {
  if (!hasLiveSupabaseConfig(config)) {
    throw new Error(
      'Standalone worker requires SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY; refusing silent local-memory fallback.',
    );
  }
  const client = createClient<Database>(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return new SupabasePipelineBackend(client);
}

export function createWorkerQueueHandler(params: {
  config: AppConfig;
  logger: StructuredLogger;
  stagehandModule: StagehandModuleContext | null;
  supabaseBackend: SupabasePipelineBackend | null;
}) {
  const { config, logger, stagehandModule, supabaseBackend } = params;

  return async (queueName: string, job: Job) => {
    if (queueName === QUEUE_NAMES.SCRAPING_MEMORY_UPDATE) {
      const data = (job.data ?? {}) as Record<string, unknown>;
      if (data.type === 'scraping-memory-update' && data.outcome && stagehandModule) {
        await stagehandModule.mem0Service.recordExtractionOutcome(
          data.outcome as Parameters<typeof stagehandModule.mem0Service.recordExtractionOutcome>[0],
        );
        return {
          processed: true,
          queueName,
          jobId: job.id,
          sourceRunId: data.sourceRunId ?? null,
        };
      }
      return { processed: true, skipped: true, queueName, jobId: job.id };
    }

    if (queueName !== QUEUE_NAMES.PRODUCT_SCRAPE) {
      logger.info('Worker dispatched stage processor', {
        stage: queueName,
        job_id: String(job.id ?? ''),
      });
      return { processed: true, queueName, jobId: job.id };
    }

    const analysisParsed = AnalysisJobPayloadSchema.safeParse(job.data);
    if (analysisParsed.success) {
      if (!supabaseBackend) {
        throw new UnrecoverableError(
          'Standalone worker cannot execute analysisJobId without live Supabase persistence backend.',
        );
      }

      const maxAttempts = typeof job.opts?.attempts === 'number' ? job.opts.attempts : 3;
      const attempt = job.attemptsMade + 1;

      try {
        return await executeAnalysisPipeline({
          analysisJobId: analysisParsed.data.analysisJobId,
          backend: supabaseBackend,
          config,
          logger,
          attempt,
          maxAttempts,
          getStagehandModule: async () => {
            if (!stagehandModule) {
              throw new Error('Stagehand module is disabled in worker configuration.');
            }
            return stagehandModule;
          },
        });
      } catch (error) {
        if (isNonRetryablePipelineError(error)) {
          throw new UnrecoverableError(error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
    }

    const directParsed = DirectScrapePayloadSchema.safeParse(job.data);
    if (directParsed.success && stagehandModule) {
      const payload = directParsed.data;
      const run = await stagehandModule.provider.start({
        marketplace: payload.marketplace,
        countryCode: payload.countryCode ?? 'IN',
        productExternalId: payload.productExternalId,
        canonicalUrl: payload.canonicalUrl,
        maxReviews: payload.maxReviews ?? config.STAGEHAND_MAX_REVIEWS_PER_PRODUCT,
        idempotencyKey: payload.idempotencyKey ?? String(job.id ?? Date.now()),
      });
      const details = stagehandModule.provider.getRunDetails(run.runId);
      return {
        processed: true,
        queueName,
        jobId: job.id,
        scrapingRunId: run.runId,
        status: run.status,
        checkpoints: details?.checkpoints ?? [],
        metrics: details?.metrics ?? null,
      };
    }

    throw new UnrecoverableError(
      `Invalid ${QUEUE_NAMES.PRODUCT_SCRAPE} payload: expected { analysisJobId: uuid }.`,
    );
  };
}

export function startWorkerHealthServer(
  port: number,
  startedAt: string,
  stagehandModule?: StagehandModuleContext | null,
): http.Server {
  const workerMetrics = getMetricsRegistry('worker');
  const server = http.createServer(async (req, res) => {
    if (req.url === '/health/metrics') {
      workerMetrics.setActiveBrowserSessions(stagehandModule?.resourceManager.activeCount ?? 0);
      const mem0 = stagehandModule
        ? await stagehandModule.mem0Service.getObservabilitySummary()
        : null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...workerMetrics.snapshot(), mem0 }));
      return;
    }

    if (req.url === '/health/live' || req.url === '/health/ready') {
      workerMetrics.setActiveBrowserSessions(stagehandModule?.resourceManager.activeCount ?? 0);
      const browserHealth = stagehandModule ? stagehandModule.getHealth() : null;
      const mem0 = stagehandModule
        ? await stagehandModule.mem0Service.getObservabilitySummary()
        : null;
      const statusCode =
        req.url === '/health/ready' && browserHealth && !browserHealth.healthy ? 503 : 200;
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: statusCode === 200 ? 'ok' : 'degraded',
          service: 'worker',
          queues: Object.values(QUEUE_NAMES),
          browserHealth,
          mem0,
          metrics: workerMetrics.snapshot(),
          startedAt,
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  server.listen(port);
  return server;
}

async function bootstrap() {
  const config = loadConfig();
  const logger = createLogger({
    service: 'worker',
    environment: config.APP_ENV,
    level: config.LOG_LEVEL,
  });

  if (config.QUEUE_MODE === 'bullmq' && config.PERSISTENCE_MODE !== 'supabase') {
    throw new Error(
      'Standalone BullMQ worker requires PERSISTENCE_MODE=supabase; refusing silent fallback to local-memory.',
    );
  }

  const supabaseBackend =
    config.PERSISTENCE_MODE === 'supabase' ? createStandaloneWorkerSupabaseBackend(config) : null;

  if (supabaseBackend) {
    await supabaseBackend.ping(4000);
  }

  const stagehandModule = config.STAGEHAND_ENABLED
    ? createStagehandModule(config, {
        supabase: supabaseBackend ? supabaseBackend.getClient() : null,
      })
    : null;
  const startedAt = new Date().toISOString();
  const server = startWorkerHealthServer(config.WORKER_HEALTH_PORT, startedAt, stagehandModule);

  let runtime: WorkerRuntime | null = null;
  if (config.QUEUE_MODE === 'bullmq') {
    runtime = createBullMQWorkerRuntime({
      config,
      logger,
      handler: createWorkerQueueHandler({
        config,
        logger,
        stagehandModule,
        supabaseBackend,
      }),
    });
  }

  logger.info('ProductTruth Worker started', {
    healthPort: config.WORKER_HEALTH_PORT,
    persistenceMode: config.PERSISTENCE_MODE,
    queueMode: config.QUEUE_MODE,
    concurrency: config.WORKER_CONCURRENCY,
    stagehandEnabled: config.STAGEHAND_ENABLED,
    browserProvider: config.STAGEHAND_BROWSER_PROVIDER,
  });

  const heartbeat = setInterval(() => {
    logger.debug('Worker heartbeat', {
      stage: 'HEARTBEAT',
      activeBrowsers: stagehandModule?.resourceManager.activeCount ?? 0,
    });
  }, config.WORKER_HEARTBEAT_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    logger.info('Worker shutting down gracefully', { signal });
    clearInterval(heartbeat);
    if (runtime) {
      await runtime.closeAll();
    }
    if (stagehandModule) {
      await stagehandModule.sessionManager.closeAllSessions();
    }
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.js'));

if (isEntrypoint) {
  bootstrap().catch((error: unknown) => {
    console.error('Failed to start ProductTruth Worker:', error);
    process.exit(1);
  });
}

import http from 'node:http';
import { loadConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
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

export function startWorkerHealthServer(
  port: number,
  startedAt: string,
  stagehandModule?: StagehandModuleContext | null,
): http.Server {
  const server = http.createServer((req, res) => {
    if (req.url === '/health/live' || req.url === '/health/ready') {
      const browserHealth = stagehandModule ? stagehandModule.getHealth() : null;
      const statusCode =
        req.url === '/health/ready' && browserHealth && !browserHealth.healthy ? 503 : 200;
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: statusCode === 200 ? 'ok' : 'degraded',
          service: 'worker',
          queues: Object.values(QUEUE_NAMES),
          browserHealth,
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

  const stagehandModule = config.STAGEHAND_ENABLED ? createStagehandModule(config) : null;
  const startedAt = new Date().toISOString();
  const server = startWorkerHealthServer(config.WORKER_HEALTH_PORT, startedAt, stagehandModule);

  let runtime: WorkerRuntime | null = null;
  if (config.QUEUE_MODE === 'bullmq') {
    runtime = createBullMQWorkerRuntime({
      config,
      logger,
      handler: async (queueName, job) => {
        if (queueName === QUEUE_NAMES.PRODUCT_SCRAPE && stagehandModule) {
          const payload = job.data as {
            marketplace?: 'amazon' | 'flipkart';
            countryCode?: string;
            productExternalId?: string;
            canonicalUrl?: string;
            maxReviews?: number;
            idempotencyKey?: string;
          };
          if (payload.canonicalUrl && payload.marketplace && payload.productExternalId) {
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
        }
        logger.info('Worker dispatched stage processor', {
          stage: queueName,
          job_id: String(job.id ?? ''),
        });
        return { processed: true, queueName, jobId: job.id };
      },
    });
  }

  logger.info('ProductTruth Worker started', {
    healthPort: config.WORKER_HEALTH_PORT,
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

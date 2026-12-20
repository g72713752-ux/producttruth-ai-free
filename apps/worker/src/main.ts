import http from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { hasLiveSupabaseConfig, loadConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import type { WorkerBrowserModuleContext } from './browser/index.js';
import { createWorkerBrowserModule } from './browser/index.js';
import { createBullMQWorkerRuntime, type WorkerRuntime } from './queues/worker-runtime.js';
import { createWorkerQueueHandler } from './pipeline/queue-handler.js';
import { SupabasePipelineBackend } from './pipeline/supabase-pipeline-backend.js';

export {
  AnalysisJobPayloadSchema,
  createWorkerQueueHandler,
  DirectScrapePayloadSchema,
} from './pipeline/queue-handler.js';
export {
  createBullMQWorkerRuntime,
  pingWorkerRedis,
  validateRedisUrl,
} from './queues/worker-runtime.js';

export function startWorkerHealthServer(
  port: number,
  startedAt: string,
  browserModule?: WorkerBrowserModuleContext | null,
  browserRequired = false,
): http.Server {
  const server = http.createServer((req, res) => {
    if (req.url === '/health/live' || req.url === '/health/ready') {
      const browserHealth = browserModule ? browserModule.getHealth() : null;
      const browserUnavailable =
        browserRequired &&
        (!browserHealth?.healthy ||
          !browserHealth.browserEnabled ||
          !browserHealth.providerConfigured);
      const statusCode = req.url === '/health/ready' && browserUnavailable ? 503 : 200;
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

export async function bootstrap() {
  const config = loadConfig();
  const logger = createLogger({
    service: 'worker',
    environment: config.APP_ENV,
    level: config.LOG_LEVEL,
  });

  const supabaseClient = hasLiveSupabaseConfig(config)
    ? createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;
  const supabaseBackend = supabaseClient ? new SupabasePipelineBackend(supabaseClient) : null;
  const browserModule =
    config.SCRAPING_PROVIDER === 'browser'
      ? createWorkerBrowserModule(config, { supabase: supabaseClient })
      : null;
  const startedAt = new Date().toISOString();
  const server = startWorkerHealthServer(
    config.WORKER_HEALTH_PORT,
    startedAt,
    browserModule,
    config.SCRAPING_PROVIDER === 'browser',
  );

  let runtime: WorkerRuntime | null = null;
  if (config.QUEUE_MODE === 'bullmq') {
    runtime = createBullMQWorkerRuntime({
      config,
      logger,
      handler: createWorkerQueueHandler({
        config,
        logger,
        browserModule,
        supabaseBackend,
      }),
    });
  }

  logger.info('ProductTruth Worker started', {
    healthPort: config.WORKER_HEALTH_PORT,
    queueMode: config.QUEUE_MODE,
    concurrency: config.WORKER_CONCURRENCY,
    browserEnabled: config.BROWSER_ENABLED,
    browserProvider: config.BROWSER_PROVIDER,
    scrapingProvider: config.SCRAPING_PROVIDER,
  });

  const heartbeat = setInterval(() => {
    logger.debug('Worker heartbeat', {
      stage: 'HEARTBEAT',
      activeBrowsers: browserModule?.resourceManager.activeCount ?? 0,
    });
  }, config.WORKER_HEARTBEAT_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    logger.info('Worker shutting down gracefully', { signal });
    clearInterval(heartbeat);
    if (runtime) {
      await runtime.closeAll();
    }
    await browserModule?.sessionManager.closeAllSessions('Worker shutdown');
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

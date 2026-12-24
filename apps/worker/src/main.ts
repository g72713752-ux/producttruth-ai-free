import http from 'node:http';
import { createClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import { hasLiveSupabaseConfig, loadConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { createLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import { createWorkerBrowserModule } from './browser/index.js';
import { SupabasePipelineBackend } from './pipeline/index.js';
import { createWorkerQueueHandler } from './pipeline/queue-handler.js';
import { createBullMQWorkerRuntime, type WorkerRuntime } from './queues/worker-runtime.js';
import type { StagehandModuleContext } from './stagehand/index.js';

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

type WorkerHealthModule =
  | StagehandModuleContext
  | Pick<
      ReturnType<typeof createWorkerBrowserModule>,
      'getHealth' | 'resourceManager' | 'sessionManager'
    >;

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

export function startWorkerHealthServer(
  port: number,
  startedAt: string,
  healthModule?: WorkerHealthModule | null,
): http.Server {
  const server = http.createServer((req, res) => {
    if (req.url === '/health/live' || req.url === '/health/ready') {
      const browserHealth = healthModule ? healthModule.getHealth() : null;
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

  const browserModule =
    config.SCRAPING_PROVIDER !== 'apify' &&
    (config.BROWSER_ENABLED || config.SCRAPING_PROVIDER === 'browser')
      ? createWorkerBrowserModule(config, {
          supabase: supabaseBackend ? supabaseBackend.getClient() : null,
        })
      : null;

  let stagehandModule: StagehandModuleContext | null = null;
  if (config.SCRAPING_PROVIDER === 'stagehand' && config.STAGEHAND_ENABLED) {
    const { createStagehandModule } = await import('./stagehand/index.js');
    stagehandModule = createStagehandModule(config);
  }

  const startedAt = new Date().toISOString();
  const server = startWorkerHealthServer(
    config.WORKER_HEALTH_PORT,
    startedAt,
    stagehandModule ?? browserModule,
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
    browserEnabled: config.BROWSER_ENABLED,
    browserProvider: config.BROWSER_PROVIDER,
    scrapingProvider: config.SCRAPING_PROVIDER,
    apifyConfigured:
      config.SCRAPING_PROVIDER === 'apify' && Boolean(config.APIFY_ACTOR_SERVICE_URL),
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
    if (browserModule) {
      await browserModule.sessionManager.closeAllSessions('Worker shutdown').catch((error) => {
        logger.warn('Failed to close browser sessions during shutdown', {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      });
    }
    if (stagehandModule) {
      await stagehandModule.sessionManager
        .closeAllSessions('Worker shutdown')
        .catch((error: unknown) => {
          logger.warn('Failed to close Stagehand sessions during shutdown', {
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        });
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

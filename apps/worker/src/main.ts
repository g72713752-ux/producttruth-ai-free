import http from 'node:http';
import { loadConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import { createBullMQWorkerRuntime, type WorkerRuntime } from './queues/worker-runtime.js';

export function startWorkerHealthServer(port: number, startedAt: string): http.Server {
  const server = http.createServer((req, res) => {
    if (req.url === '/health/live' || req.url === '/health/ready') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'worker',
          queues: Object.values(QUEUE_NAMES),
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

  const startedAt = new Date().toISOString();
  const server = startWorkerHealthServer(config.WORKER_HEALTH_PORT, startedAt);

  let runtime: WorkerRuntime | null = null;
  if (config.QUEUE_MODE === 'bullmq') {
    runtime = createBullMQWorkerRuntime({
      config,
      logger,
      handler: async (queueName, job) => {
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
  });

  const heartbeat = setInterval(() => {
    logger.debug('Worker heartbeat', { stage: 'HEARTBEAT' });
  }, config.WORKER_HEARTBEAT_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    logger.info('Worker shutting down gracefully', { signal });
    clearInterval(heartbeat);
    if (runtime) {
      await runtime.closeAll();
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

import { Worker, type Job, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import type { AppConfig } from '@producttruth/config';
import type { StructuredLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';

export const DEFAULT_BULLMQ_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: 500,
  removeOnFail: 500,
};

export function validateWorkerRedisUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('QUEUE_MODE=bullmq requires a non-empty REDIS_URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid REDIS_URL for BullMQ worker: ${trimmed}`);
  }
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(
      `Unsupported REDIS_URL protocol "${parsed.protocol}"; expected redis: or rediss:.`,
    );
  }
  return trimmed;
}

export async function pingWorkerRedis(rawUrl: string, timeoutMs = 2000): Promise<void> {
  const redisUrl = validateWorkerRedisUrl(rawUrl);
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    connectTimeout: timeoutMs,
  });
  client.on('error', () => {
    // Handled via awaited connect/ping call below
  });
  try {
    await Promise.race([
      (async () => {
        await client.connect();
        const pong = await client.ping();
        if (pong !== 'PONG') {
          throw new Error(`Unexpected Redis PING response: ${pong}`);
        }
      })(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Redis PING timed out after ${timeoutMs}ms`)), timeoutMs),
      ),
    ]);
  } finally {
    client.disconnect(false);
  }
}

export interface WorkerRuntime {
  workers: Worker[];
  checkReady: (timeoutMs?: number) => Promise<void>;
  closeAll: () => Promise<void>;
}

export type QueueProcessorHandler = (queueName: string, job: Job) => Promise<unknown>;

export function createBullMQWorkerRuntime(params: {
  config: AppConfig;
  logger: StructuredLogger;
  handler: QueueProcessorHandler;
}): WorkerRuntime {
  const { config, logger, handler } = params;
  const redisUrl = validateWorkerRedisUrl(config.REDIS_URL);
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const workers: Worker[] = [];

  for (const queueName of Object.values(QUEUE_NAMES)) {
    const worker = new Worker(
      queueName,
      async (job) => {
        const started = Date.now();
        logger.info('Processing BullMQ job', {
          queue: queueName,
          job_id: String(job.id ?? ''),
          attempt: job.attemptsMade + 1,
        });
        try {
          const result = await handler(queueName, job);
          logger.info('Completed BullMQ job', {
            queue: queueName,
            job_id: String(job.id ?? ''),
            duration_ms: Date.now() - started,
          });
          return result;
        } catch (error) {
          logger.error('BullMQ job failed', {
            queue: queueName,
            job_id: String(job.id ?? ''),
            duration_ms: Date.now() - started,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      },
      {
        connection,
        concurrency: config.WORKER_CONCURRENCY,
        stalledInterval: 30_000,
        maxStalledCount: 2,
      },
    );

    worker.on('error', (err) => {
      logger.error('BullMQ worker connection error', {
        queue: queueName,
        errorMessage: err.message,
      });
    });

    worker.on('stalled', (jobId) => {
      logger.warn('Detected stalled BullMQ job', { queue: queueName, job_id: jobId });
    });

    worker.on('failed', (job, err) => {
      logger.error('BullMQ worker job entered failed/DLQ state', {
        queue: queueName,
        job_id: String(job?.id ?? ''),
        errorMessage: err.message,
      });
    });

    workers.push(worker);
  }

  return {
    workers,
    checkReady: async (timeoutMs = 2000) => {
      await pingWorkerRedis(redisUrl, timeoutMs);
      await Promise.all(workers.map((w) => w.waitUntilReady()));
    },
    closeAll: async () => {
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}

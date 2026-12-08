import { Worker, type Job } from 'bullmq';
import type { AppConfig } from '@producttruth/config';
import type { StructuredLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';

export interface WorkerRuntime {
  workers: Worker[];
  closeAll: () => Promise<void>;
}

export type QueueProcessorHandler = (queueName: string, job: Job) => Promise<unknown>;

export function createBullMQWorkerRuntime(params: {
  config: AppConfig;
  logger: StructuredLogger;
  handler: QueueProcessorHandler;
}): WorkerRuntime {
  const { config, logger, handler } = params;
  const connection = { url: config.REDIS_URL };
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
    closeAll: async () => {
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}

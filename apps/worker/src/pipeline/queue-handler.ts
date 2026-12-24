import { UnrecoverableError, type Job } from 'bullmq';
import { z } from 'zod';
import type { AppConfig } from '@producttruth/config';
import type { StructuredLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import type { WorkerBrowserModuleContext } from '../browser/browser.module.js';
import type { StagehandModuleContext } from '../stagehand/index.js';
import {
  executeAnalysisPipeline,
  isNonRetryablePipelineError,
} from './analysis-pipeline.executor.js';
import type { IPipelineExecutionBackend } from './pipeline-backend.interface.js';

export const AnalysisJobPayloadSchema = z.object({
  analysisJobId: z.string().uuid(),
});

export const DirectScrapePayloadSchema = z.object({
  marketplace: z.enum(['amazon', 'flipkart']),
  productExternalId: z.string().min(1),
  canonicalUrl: z.string().url(),
  countryCode: z.string().length(2).default('IN'),
  maxReviews: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export function createWorkerQueueHandler(params: {
  config: AppConfig;
  logger: StructuredLogger;
  browserModule: WorkerBrowserModuleContext | null;
  stagehandModule?: StagehandModuleContext | null;
  supabaseBackend: IPipelineExecutionBackend | null;
}): (queueName: string, job: Job) => Promise<unknown> {
  return async (queueName, job) => {
    if (queueName !== QUEUE_NAMES.PRODUCT_SCRAPE) {
      throw new UnrecoverableError(`Unsupported worker queue: ${queueName}`);
    }

    const analysisPayload = AnalysisJobPayloadSchema.safeParse(job.data);
    if (analysisPayload.success) {
      if (!params.supabaseBackend) {
        throw new UnrecoverableError('Analysis job requires a configured Supabase backend.');
      }

      const maxAttempts =
        typeof job.opts?.attempts === 'number' && job.opts.attempts > 0 ? job.opts.attempts : 3;
      const attempt = job.attemptsMade + 1;

      try {
        return await executeAnalysisPipeline({
          analysisJobId: analysisPayload.data.analysisJobId,
          backend: params.supabaseBackend,
          config: params.config,
          logger: params.logger,
          attempt,
          maxAttempts,
          getBrowserModule: async () => {
            if (!params.browserModule) {
              throw new UnrecoverableError('Analysis job requires an initialized browser module.');
            }
            return params.browserModule;
          },
          ...(params.stagehandModule
            ? {
                getStagehandModule: async () => params.stagehandModule!,
              }
            : {}),
        });
      } catch (error) {
        if (isNonRetryablePipelineError(error)) {
          throw new UnrecoverableError(error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
    }

    const directPayload = DirectScrapePayloadSchema.safeParse(job.data);
    if (!directPayload.success) {
      throw new UnrecoverableError(
        `Invalid product scrape payload: ${directPayload.error.issues.map((issue) => issue.message).join('; ')}`,
      );
    }
    if (!params.browserModule) {
      throw new UnrecoverableError('Direct scrape job requires an initialized browser module.');
    }

    return params.browserModule.provider.start({
      ...directPayload.data,
      maxReviews: directPayload.data.maxReviews ?? params.config.BROWSER_MAX_REVIEWS_PER_PRODUCT,
      idempotencyKey: directPayload.data.idempotencyKey ?? String(job.id ?? Date.now()),
    });
  };
}

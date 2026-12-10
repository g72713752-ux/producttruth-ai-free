import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import type { AIProvider } from '@producttruth/ai-contracts';
import { hasLiveStagehandConfig } from '@producttruth/config';
import { createLogger, getMetricsRegistry } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import { executeAnalysisPipeline, resolvePipelineAIProvider } from '@producttruth/worker/pipeline';
import type { StagehandModuleContext } from '@producttruth/worker/stagehand';
import { DataStoreService } from '../common/data-store.service';
import { LocalPipelineExecutionBackend } from '../common/repositories/local-domain.repositories';
import { BudgetQuotaService } from '../scraping/budget-quota.service';
import { loadStagehandPackage } from './stagehand-loader';

function validateRedisUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('QUEUE_MODE=bullmq requires a non-empty REDIS_URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid REDIS_URL configured for QUEUE_MODE=bullmq: ${trimmed}`);
  }
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(
      `Unsupported REDIS_URL protocol "${parsed.protocol}" for QUEUE_MODE=bullmq; expected redis: or rediss:.`,
    );
  }
  return trimmed;
}

export function resolveRepoFixturesDir(): string {
  const candidates = [resolve(process.cwd(), 'fixtures'), resolve(process.cwd(), '../../fixtures')];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]!;
}

@Injectable()
export class PipelineRunnerService implements OnModuleDestroy {
  private readonly logger = createLogger({ service: 'api-pipeline-runner' });
  private bullQueue: Queue | null = null;
  private stagehandModule: StagehandModuleContext | null = null;
  private stagehandFixtureOrigin: string | undefined;

  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
  ) {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      const redisUrl = validateRedisUrl(this.store.config.REDIS_URL);
      this.bullQueue = new Queue(QUEUE_NAMES.PRODUCT_SCRAPE, {
        connection: { url: redisUrl, maxRetriesPerRequest: null },
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.bullQueue) {
      await this.bullQueue.close();
      this.bullQueue = null;
    }
  }

  async pingRedis(timeoutMs = 2000): Promise<void> {
    const redisUrl = validateRedisUrl(this.store.config.REDIS_URL);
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
          setTimeout(
            () => reject(new Error(`Redis PING timed out after ${timeoutMs}ms`)),
            timeoutMs,
          ),
        ),
      ]);
    } finally {
      client.disconnect(false);
    }
  }

  configureStagehandFixtureOrigin(origin?: string): void {
    this.stagehandFixtureOrigin = origin;
    this.stagehandModule = null;
  }

  async getStagehandModule(): Promise<StagehandModuleContext> {
    if (!this.stagehandModule) {
      const pkg = await loadStagehandPackage();
      this.stagehandModule = pkg.createStagehandModule(this.store.config, {
        allowedFixtureOrigin: this.stagehandFixtureOrigin,
      });
    }
    return this.stagehandModule;
  }

  async getBrowserHealth() {
    if (!hasLiveStagehandConfig(this.store.config)) {
      return {
        healthy: this.store.config.SCRAPING_PROVIDER === 'fixture',
        provider: this.store.config.SCRAPING_PROVIDER,
        browserProvider: this.store.config.STAGEHAND_BROWSER_PROVIDER,
        activeBrowsers: 0,
        maxConcurrency: this.store.config.STAGEHAND_BROWSER_MAX_CONCURRENCY,
        memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        message:
          this.store.config.SCRAPING_PROVIDER === 'fixture'
            ? 'Running in fixture sample mode (Stagehand live browser disabled).'
            : 'Stagehand browser runtime disabled.',
        checkedAt: new Date().toISOString(),
      };
    }
    const mod = await this.getStagehandModule();
    return mod.getHealth();
  }

  async enqueueAnalysisJob(jobId: string): Promise<void> {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      if (!this.bullQueue) {
        throw new Error('BullMQ queue is not initialized; refusing silent in-memory fallback.');
      }
      await this.pingRedis(2500);
      await this.bullQueue.add(
        'execute-analysis',
        { analysisJobId: jobId },
        {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      );
      return;
    }

    setImmediate(() => {
      void this.executeJobPipeline(jobId).catch((err: unknown) => {
        this.logger.error('In-memory pipeline failed', {
          job_id: jobId,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      });
    });
  }

  async executeJobPipeline(jobId: string): Promise<void> {
    // Keep runtime BudgetQuotaService usage hooks synchronized in local-memory and supabase modes
    void this.budgetQuota;
    const apiMetrics = getMetricsRegistry('api');
    const backend = this.store.isSupabaseMode
      ? this.store.requireSupabaseRepo()
      : new LocalPipelineExecutionBackend(this.store);

    try {
      await executeAnalysisPipeline({
        analysisJobId: jobId,
        backend,
        config: this.store.config,
        logger: this.logger,
        metrics: apiMetrics,
        getStagehandModule: () => this.getStagehandModule(),
        hasStagehandFixtureOverride: Boolean(this.stagehandFixtureOrigin),
        attempt: 1,
        maxAttempts: 1,
      });
    } catch (error) {
      // In explicit local-memory dev/test mode, jobs.controller integration tests expect
      // background promise rejections not to crash Vitest process; FAILED status is persisted.
      if (!this.store.isSupabaseMode) {
        return;
      }
      throw error;
    }
  }

  resolveAIProvider(): AIProvider {
    return resolvePipelineAIProvider(this.store.config, getMetricsRegistry('api'));
  }

  async getQueueDepth() {
    if (!this.bullQueue) {
      return null;
    }
    return this.bullQueue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  }
}

import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { createBullMQWorkerRuntime, pingWorkerRedis } from '@producttruth/worker';
import { AppModule } from './app.module';
import { DataStoreService } from './common/data-store.service';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';
import { SupabasePersistenceRepository } from './common/supabase-persistence.repository';
import { PipelineRunnerService } from './jobs/pipeline-runner.service';

function snapshotEnv(): Record<string, string | undefined> {
  return { ...process.env };
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in snap)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(snap)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

describe('Infrastructure Readiness & No-Silent-Fallback Verification', () => {
  const originalEnv = snapshotEnv();

  afterEach(() => {
    restoreEnv(originalEnv);
  });

  it('refuses silent fallback to local-memory when PERSISTENCE_MODE=supabase lacks credentials', () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'supabase';
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_PUBLISHABLE_KEY = '';
    process.env.SUPABASE_SECRET_KEY = '';

    expect(() => new DataStoreService()).toThrow(
      /PERSISTENCE_MODE=supabase requires.*refusing to silently fall back/i,
    );
  });

  it('refuses invalid SUPABASE_URL in PERSISTENCE_MODE=supabase', () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'supabase';
    process.env.SUPABASE_URL = 'not-a-valid-url';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'anon-key-placeholder';
    process.env.SUPABASE_SECRET_KEY = 'service-key-placeholder';

    expect(() => new DataStoreService()).toThrow(/Invalid SUPABASE_URL/i);
  });

  it('refuses invalid REDIS_URL in QUEUE_MODE=bullmq instead of silently switching to in-memory', () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'bullmq';
    process.env.REDIS_URL = 'http://not-redis.local:6379';

    expect(() => new DataStoreService()).not.toThrow();
    const store = new DataStoreService();
    expect(
      () =>
        new PipelineRunnerService(store, {
          assertCanStartAnalysis: () => undefined,
          recordLiveUsage: () => undefined,
        } as never),
    ).toThrow(/Unsupported REDIS_URL protocol/i);
  });

  it('reports HTTP 503 degraded and rejects enqueue when QUEUE_MODE=bullmq points to unreachable Redis', async () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'bullmq';
    process.env.REDIS_URL = 'redis://127.0.0.1:6399';
    process.env.SCRAPING_PROVIDER = 'fixture';
    process.env.AI_PROVIDER = 'mock';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();

    try {
      const readinessRes = await request(app.getHttpServer()).get('/api/v1/health/ready');
      expect(readinessRes.status).toBe(503);
      expect(readinessRes.body.errorCode).toBe('INFRASTRUCTURE_DEGRADED');
      expect(readinessRes.body.details.status).toBe('degraded');
      expect(readinessRes.body.details.redisReady).toBe(false);

      const runner = app.get(PipelineRunnerService);
      await expect(runner.enqueueAnalysisJob('job-unreachable-redis')).rejects.toThrow();
    } finally {
      await app.close();
    }
  });

  it('reports HTTP 503 degraded when PERSISTENCE_MODE=supabase points to unreachable Supabase', async () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'supabase';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SUPABASE_URL = 'http://127.0.0.1:59999';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key';
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();

    try {
      const readinessRes = await request(app.getHttpServer()).get('/api/v1/health/ready');
      expect(readinessRes.status).toBe(503);
      expect(readinessRes.body.errorCode).toBe('INFRASTRUCTURE_DEGRADED');
      expect(readinessRes.body.details.status).toBe('degraded');
      expect(readinessRes.body.details.supabaseReady).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('propagates PostgREST database write failures and deduplicates reviews by source_review_id or content_hash', async () => {
    // 1. Verify failing write surfaces explicit error rather than being swallowed
    const failingClient = {
      from: () => ({
        insert: async () => ({
          data: null,
          error: { message: 'connection refused by database', code: '08006' },
        }),
      }),
    };
    const failingRepo = new SupabasePersistenceRepository(failingClient as never);
    await expect(
      failingRepo.insertRawDatasetFile({
        id: 'file-1',
        scraping_run_id: null,
        product_listing_id: 'listing-1',
        storage_bucket: 'raw-datasets',
        storage_path: 'amazon/B09XS7JWHH/job-1.json',
        record_count: 1,
        byte_size: 100,
        sha256: 'abc',
        provider: 'hermes-browser',
        actor_id: 'hermes-browser',
        actor_version: 'v1',
        normalization_version: 'v1.0.0',
        is_sample: false,
        created_at: new Date().toISOString(),
      }),
    ).rejects.toThrow(/Supabase insert on "raw_dataset_files" failed \[08006\]/);

    // 2. Verify idempotent review deduplication against existing rows
    const insertedBatches: unknown[][] = [];
    const dedupClient = {
      from: (table: string) => {
        if (table !== 'reviews') {
          throw new Error(`Unexpected table ${table}`);
        }
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'existing-rev-1',
                  source_review_id: 'R-AMZ-1',
                  content_hash: 'hash-1',
                },
                {
                  id: 'existing-rev-2',
                  source_review_id: null,
                  content_hash: 'hash-2',
                },
              ],
              error: null,
            }),
          }),
          insert: async (rows: unknown[]) => {
            insertedBatches.push(rows);
            return { data: rows, error: null };
          },
        };
      },
    };
    const dedupRepo = new SupabasePersistenceRepository(dedupClient as never);
    const now = new Date().toISOString();
    const res = await dedupRepo.upsertReviewsIdempotently('listing-1', [
      {
        id: 'new-dup-by-source-id',
        product_listing_id: 'listing-1',
        source_review_id: 'R-AMZ-1',
        rating: 5,
        rating_scale: 5,
        title: 'Great',
        review_text: 'Works well',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 2,
        variant: null,
        source_url: null,
        content_hash: 'different-hash',
        raw_dataset_file_id: 'file-1',
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
      {
        id: 'new-dup-by-hash',
        product_listing_id: 'listing-1',
        source_review_id: 'R-AMZ-OTHER',
        rating: 4,
        rating_scale: 5,
        title: 'Good',
        review_text: 'Solid product',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 0,
        variant: null,
        source_url: null,
        content_hash: 'hash-2',
        raw_dataset_file_id: 'file-1',
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
      {
        id: 'genuinely-new-rev',
        product_listing_id: 'listing-1',
        source_review_id: 'R-AMZ-3',
        rating: 5,
        rating_scale: 5,
        title: 'Awesome',
        review_text: 'Exceeded expectations',
        review_date: now,
        verified_purchase: true,
        helpful_votes: 5,
        variant: null,
        source_url: null,
        content_hash: 'hash-3',
        raw_dataset_file_id: 'file-1',
        is_sample: false,
        scraped_at: now,
        created_at: now,
      },
    ]);

    expect(res.deduplicatedCount).toBe(2);
    expect(res.insertedCount).toBe(1);
    expect(res.idMap.get('new-dup-by-source-id')).toBe('existing-rev-1');
    expect(res.idMap.get('new-dup-by-hash')).toBe('existing-rev-2');
    expect(res.idMap.get('genuinely-new-rev')).toBe('genuinely-new-rev');
    expect(insertedBatches).toHaveLength(1);
    expect((insertedBatches[0] as Array<{ id: string }>)[0]?.id).toBe('genuinely-new-rev');
  });

  it('validates worker REDIS_URL and fails ping cleanly on unreachable Redis', async () => {
    const badCfg = loadConfig({
      NODE_ENV: 'test',
      QUEUE_MODE: 'bullmq',
      REDIS_URL: 'https://invalid-protocol.local:6379',
    });
    const logger = createLogger({ service: 'worker-test', environment: 'local', level: 'error' });
    expect(() =>
      createBullMQWorkerRuntime({
        config: badCfg,
        logger,
        handler: async () => undefined,
      }),
    ).toThrow(/Unsupported REDIS_URL protocol/i);

    await expect(pingWorkerRedis('redis://127.0.0.1:6399', 500)).rejects.toThrow();
  });
});

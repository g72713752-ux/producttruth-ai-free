import 'reflect-metadata';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APIFY_AMAZON_ACTOR_ID, APIFY_FLIPKART_ACTOR_ID } from '@producttruth/scraping-contracts';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';
import { PipelineRunnerService } from './jobs/pipeline-runner.service';

describe('Apify local actor service API integration', () => {
  let app: INestApplication;
  let store: DataStoreService;
  let authService: AuthService;
  let actorServer: http.Server;
  let actorOrigin = '';
  let lastFlipkartPayload: Record<string, unknown> | null = null;

  beforeAll(async () => {
    actorServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const url = req.url ?? '';
        const json = (status: number, body: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(body));
        };
        if (req.method === 'GET' && url === '/health') {
          return json(200, { ok: true, actors: ['flipkart', 'amazon'] });
        }
        if (req.method === 'GET' && url === '/api/actors') {
          return json(200, {
            actors: {
              flipkart: { sourceActorId: APIFY_FLIPKART_ACTOR_ID },
              amazon: { sourceActorId: APIFY_AMAZON_ACTOR_ID },
            },
          });
        }
        if (req.method === 'POST' && url === '/api/run/flipkart') {
          lastFlipkartPayload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
            string,
            unknown
          >;
          return json(200, {
            runId: 'api-fk-run-1',
            actor: 'flipkart-reviews-scraper',
            startedAt: '2026-12-24T10:00:00.000Z',
            finishedAt: '2026-12-24T10:00:02.000Z',
            items: [
              {
                product_name: 'API Integrated Running Shoes',
                product_id: 'PID1234567890',
                page_product_id: 'PID1234567890',
                review_id: 'api-fk-review-1',
                rating: 5,
                title: 'Great shoes',
                review_text: 'Comfortable and durable for daily runs.',
                date: 'Apr, 2023',
                verified_purchase: true,
                helpful_count: 7,
                product_variant: 'Size: 9',
                review_url:
                  'https://www.flipkart.com/reviews/PID1234567890:1?reviewId=api-fk-review-1',
              },
            ],
            meta: { total_items: 1 },
            error: null,
          });
        }
        if (req.method === 'POST' && url === '/api/run/amazon') {
          return json(200, {
            runId: 'api-amz-run-1',
            items: [
              {
                error: 'no_results_found',
                errorDescription:
                  'Amazon hides customer reviews from logged-out sessions (sign-in gate).',
                input: 'https://www.amazon.in/dp/B09XS7JWHH',
                url: 'https://www.amazon.in/dp/B09XS7JWHH',
              },
            ],
            meta: { entries: [{ sign_in_required: true }] },
            error: null,
          });
        }
        return json(404, { detail: 'not found' });
      });
    });
    await new Promise<void>((resolve) => actorServer.listen(0, '127.0.0.1', resolve));
    actorOrigin = `http://127.0.0.1:${(actorServer.address() as AddressInfo).port}`;

    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'apify';
    process.env.APIFY_ACTOR_SERVICE_URL = actorOrigin;
    process.env.APIFY_FLIPKART_ACTOR_ID = APIFY_FLIPKART_ACTOR_ID;
    process.env.APIFY_AMAZON_ACTOR_ID = APIFY_AMAZON_ACTOR_ID;
    process.env.AI_PROVIDER = 'mock';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
    store = app.get(DataStoreService);
    authService = app.get(AuthService);
    store.resetForTests();
  });

  beforeEach(() => {
    lastFlipkartPayload = null;
    store.resetForTests();
  });

  afterAll(async () => {
    await app?.close();
    if (actorServer) {
      actorServer.closeAllConnections?.();
      await new Promise<void>((resolve) => actorServer.close(() => resolve()));
    }
  });

  it('reports Apify accurately on health and Data Lab while preserving existing keys', async () => {
    const httpServer = app.getHttpServer();
    const health = await request(httpServer).get('/api/v1/health').expect(200);
    expect(health.body.scrapingProvider).toBe('apify');
    expect(health.body.apifyConfigured).toBe(true);
    expect(health.body.browserProvider).toBeNull();
    expect(health.body.stagehandConfigured).toBe(false);
    expect(health.body.browserConfigured).toBe(false);
    expect(health.body.liveScrapingConfigured).toBe(true);
    expect(health.body.apifyActorServiceUrl).toBe(actorOrigin);

    const ready = await request(httpServer).get('/api/v1/health/ready').expect(200);
    expect(ready.body.apifyConfigured).toBe(true);
    expect(ready.body.scrapingProvider).toBe('apify');

    const admin = authService.localSignUp({
      email: 'apify-admin@example.com',
      password: 'AdminPassword123!',
      role: 'admin',
    });
    const quota = await request(httpServer)
      .get('/api/v1/data-lab/quota')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(quota.body.scrapingProvider).toBe('apify');
    expect(quota.body.browserProvider).toBeNull();
    expect(quota.body.apifyConfigured).toBe(true);
    expect(quota.body.stagehandEnabled).toBeDefined();

    const browserHealth = await request(httpServer)
      .get('/api/v1/admin/browser-health')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(browserHealth.body.provider).toBe('apify');
    expect(browserHealth.body.healthy).toBe(true);
    expect(browserHealth.body.browserProvider).toBeNull();
  });

  it('executes a standard FLIPKART job through Apify with zero-cost telemetry and no browser rows', async () => {
    const httpServer = app.getHttpServer();
    const user = authService.localSignUp({
      email: 'apify-user@example.com',
      password: 'Password123!',
    });
    const admin = authService.localSignUp({
      email: 'apify-observer@example.com',
      password: 'AdminPassword123!',
      role: 'admin',
    });
    const now = new Date().toISOString();
    const productId = store.newId();
    const listingId = store.newId();
    const jobId = store.newId();
    store.mutateLocalState((state) => {
      state.products.push({
        id: productId,
        name: 'Pending Product',
        brand: null,
        category: 'electronics',
        description: null,
        image_url: null,
        created_at: now,
        updated_at: now,
      });
      state.productListings.push({
        id: listingId,
        product_id: productId,
        marketplace: 'flipkart',
        external_product_id: 'PID1234567890',
        canonical_url: 'https://www.flipkart.com/demo/p/itm123?pid=PID1234567890',
        country_code: 'IN',
        currency: 'INR',
        last_scraped_at: null,
        created_at: now,
      });
      state.analysisJobs.push({
        id: jobId,
        user_id: user.user.userId,
        product_listing_id: listingId,
        status: 'QUEUED',
        progress: 0,
        mode: 'standard',
        requested_review_limit: 20,
        collected_review_count: 0,
        qualified_review_count: 0,
        rejected_review_count: 0,
        error_code: null,
        error_message: null,
        idempotency_key: `apify-api-${jobId}`,
        pipeline_version: 'v1.0.0',
        started_at: null,
        completed_at: null,
        created_at: now,
      });
    });

    const runner = app.get(PipelineRunnerService);
    await runner.executeJobPipeline(jobId);

    expect(lastFlipkartPayload).toMatchObject({
      startUrl: 'https://www.flipkart.com/demo/p/itm123?pid=PID1234567890',
      results_wanted: 20,
      max_pages: 20,
    });

    const job = store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    expect(job?.status).toBe('COMPLETED');
    expect(job?.collected_review_count).toBe(1);

    const scrapingRes = await request(httpServer)
      .get('/api/v1/admin/scraping')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(scrapingRes.body.scrapingJobs).toHaveLength(1);
    expect(scrapingRes.body.scrapingJobs[0].provider).toBe('apify');
    expect(scrapingRes.body.scrapingRuns).toHaveLength(1);
    expect(scrapingRes.body.scrapingRuns[0]).toMatchObject({
      provider: 'apify',
      actor_id: APIFY_FLIPKART_ACTOR_ID,
      actor_run_id: 'api-fk-run-1',
      estimated_cost: 0,
      actual_cost: 0,
      currency: 'USD',
    });
    expect(scrapingRes.body.browserSessions).toHaveLength(0);
    expect(scrapingRes.body.browserRuns).toHaveLength(0);
    expect(scrapingRes.body.scrapingPageCheckpoints).toHaveLength(0);

    const state = store.readLocalState();
    expect(state.rawDatasetFiles).toHaveLength(1);
    expect(state.rawDatasetFiles[0]).toMatchObject({
      provider: 'apify',
      actor_id: APIFY_FLIPKART_ACTOR_ID,
      is_sample: false,
    });
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]).toMatchObject({
      source_review_id: 'api-fk-review-1',
      rating: 5,
      title: 'Great shoes',
      helpful_votes: 7,
      variant: 'Size: 9',
      is_sample: false,
    });
    expect(state.products.find((p) => p.id === productId)?.name).toBe(
      'API Integrated Running Shoes',
    );
  });

  it('handles Amazon sign-in gate error items as PARTIAL with a clear message', async () => {
    const user = authService.localSignUp({
      email: 'apify-amazon-user@example.com',
      password: 'Password123!',
    });
    const now = new Date().toISOString();
    const productId = store.newId();
    const listingId = store.newId();
    const jobId = store.newId();
    store.mutateLocalState((state) => {
      state.products.push({
        id: productId,
        name: 'Amazon Product',
        brand: null,
        category: 'electronics',
        description: null,
        image_url: null,
        created_at: now,
        updated_at: now,
      });
      state.productListings.push({
        id: listingId,
        product_id: productId,
        marketplace: 'amazon',
        external_product_id: 'B09XS7JWHH',
        canonical_url: 'https://www.amazon.in/dp/B09XS7JWHH',
        country_code: 'IN',
        currency: 'INR',
        last_scraped_at: null,
        created_at: now,
      });
      state.analysisJobs.push({
        id: jobId,
        user_id: user.user.userId,
        product_listing_id: listingId,
        status: 'QUEUED',
        progress: 0,
        mode: 'standard',
        requested_review_limit: 20,
        collected_review_count: 0,
        qualified_review_count: 0,
        rejected_review_count: 0,
        error_code: null,
        error_message: null,
        idempotency_key: `apify-api-amz-${jobId}`,
        pipeline_version: 'v1.0.0',
        started_at: null,
        completed_at: null,
        created_at: now,
      });
    });

    const runner = app.get(PipelineRunnerService);
    await runner.executeJobPipeline(jobId);

    const job = store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    expect(job?.status).toBe('PARTIAL');
    expect(job?.error_code).toBe('AMAZON_SIGN_IN_REQUIRED');
    expect(job?.error_message).toMatch(/sign-in gate/i);
    const state = store.readLocalState();
    expect(state.reviews).toHaveLength(0);
    expect(state.rawDatasetFiles[0]?.provider).toBe('apify');
    expect(state.scrapingJobs.find((sj) => sj.analysis_job_id === jobId)?.provider).toBe('apify');
  });
});

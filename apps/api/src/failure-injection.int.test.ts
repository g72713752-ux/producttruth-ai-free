import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';

describe('ProductTruth AI Failure-Injection Integration Suite', () => {
  let app: INestApplication;
  let store: DataStoreService;
  let authService: AuthService;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'fixture';
    process.env.AI_PROVIDER = 'mock';
    process.env.APIFY_WEBHOOK_SECRET = 'fi-webhook-secret';
    process.env.CREDENTIALS_ENCRYPTION_KEY = '';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();

    store = app.get(DataStoreService);
    authService = app.get(AuthService);
  });

  beforeEach(() => {
    store.resetForTests();
  });

  afterAll(async () => {
    await app.close();
  });

  it('disables BYOK credential storage cleanly when CREDENTIALS_ENCRYPTION_KEY is unconfigured', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi1@example.com', password: 'Password123!' });

    const res = await request(http)
      .post('/api/v1/data-lab/credentials/apify')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ apiToken: 'apify_api_1234567890abcdef', consentAccepted: true })
      .expect(503);

    expect(res.body.errorCode).toBe('BYOK_ENCRYPTION_KEY_UNCONFIGURED');
  });

  it('refuses live standard scraping when global budget is exhausted while allowing sample mode', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi2@example.com', password: 'Password123!' });
    const admin = authService.localSignUp({
      email: 'fiadmin@example.com',
      password: 'AdminPassword123!',
      role: 'admin',
    });

    await request(http)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ dailyGlobalBudgetUsd: 0 })
      .expect(200);

    const blocked = await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'standard',
        reviewLimit: 20,
      })
      .expect(403);

    expect(blocked.body.errorCode).toBe('GLOBAL_SCRAPE_BUDGET_EXHAUSTED');

    await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'sample',
        reviewLimit: 20,
      })
      .expect(201);
  });

  it('deduplicates repeated Apify webhooks for a persisted scraping run', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi3@example.com', password: 'Password123!' });

    const jobId = store.newId();
    const scrapingJobId = store.newId();
    const now = new Date().toISOString();

    store.mutateLocalState((s) => {
      const productId = store.newId();
      const listingId = store.newId();
      s.products.push({
        id: productId,
        name: 'Test Product',
        brand: null,
        category: 'electronics',
        description: null,
        image_url: null,
        created_at: now,
        updated_at: now,
      });
      s.productListings.push({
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
      s.analysisJobs.push({
        id: jobId,
        user_id: user.user.userId,
        product_listing_id: listingId,
        status: 'COMPLETED',
        progress: 100,
        mode: 'standard',
        requested_review_limit: 20,
        collected_review_count: 0,
        qualified_review_count: 0,
        rejected_review_count: 0,
        error_code: null,
        error_message: null,
        idempotency_key: 'fi-idem-run',
        pipeline_version: 'v1.0.0',
        started_at: now,
        completed_at: now,
        created_at: now,
      });
      s.scrapingJobs.push({
        id: scrapingJobId,
        analysis_job_id: jobId,
        product_listing_id: listingId,
        user_id: user.user.userId,
        provider: 'apify',
        mode: 'standard',
        status: 'RUNNING',
        requested_limit: 20,
        idempotency_key: 'fi-scrape-idem',
        created_at: now,
        updated_at: now,
      });
      s.scrapingRuns.push({
        id: store.newId(),
        scraping_job_id: scrapingJobId,
        provider: 'apify',
        actor_id: 'actor-amazon-1',
        actor_run_id: 'run-dup-test-1',
        dataset_id: 'ds-dup-test-1',
        actor_status: 'RUNNING',
        attempt_number: 1,
        started_at: now,
        finished_at: null,
        estimated_cost: 0.01,
        actual_cost: null,
        currency: 'USD',
        error_code: null,
        error_message: null,
        created_at: now,
      });
    });

    const payload = {
      eventType: 'ACTOR.RUN.SUCCEEDED',
      eventData: { actorId: 'actor-amazon-1', actorRunId: 'run-dup-test-1' },
      resource: {
        id: 'run-dup-test-1',
        actId: 'actor-amazon-1',
        status: 'SUCCEEDED',
        defaultDatasetId: 'ds-dup-test-1',
        usageTotalUsd: 0.009,
      },
    };

    const first = await request(http)
      .post('/api/v1/webhooks/apify')
      .set('x-apify-webhook-secret', 'fi-webhook-secret')
      .send(payload)
      .expect(202);
    expect(first.body.deduplicated).toBe(false);

    const second = await request(http)
      .post('/api/v1/webhooks/apify')
      .set('x-apify-webhook-secret', 'fi-webhook-secret')
      .send(payload)
      .expect(202);
    expect(second.body.deduplicated).toBe(true);
  });

  it('marks products with fewer than 10 reviews as INELIGIBLE and returns null truthScore', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi4@example.com', password: 'Password123!' });

    const res = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B0INSUFF01',
        mode: 'sample',
        reviewLimit: 10,
      })
      .expect(201);

    for (let i = 0; i < 30; i++) {
      const poll = await request(http)
        .get(`/api/v1/jobs/${res.body.jobId}`)
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      if (poll.body.status === 'COMPLETED' || poll.body.status === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 30));
    }

    const report = await request(http)
      .get(`/api/v1/products/${res.body.productId}/report`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(report.body.truthScore.eligibility).toBe('INELIGIBLE');
    expect(report.body.truthScore.truth_score).toBeNull();
    expect(report.body.truthScore.warning_level).toBe('INSUFFICIENT_EVIDENCE');
  });
});

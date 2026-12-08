import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PipelineRunnerService } from './jobs/pipeline-runner.service';
import { startFixtureHtmlServer } from '@producttruth/worker/stagehand';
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
    process.env.STAGEHAND_ENABLED = 'true';
    process.env.STAGEHAND_BROWSER_PROVIDER = 'local';
    process.env.AI_PROVIDER = 'mock';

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

  it('rejects retired BYOK mode cleanly on Data Lab scrape endpoint', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi1@example.com', password: 'Password123!' });

    await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'byok',
        reviewLimit: 20,
      })
      .expect(400);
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

  it('rejects duplicate idempotency keys gracefully without creating duplicate active scraping runs', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({ email: 'fi3@example.com', password: 'Password123!' });

    const payload = {
      url: 'https://www.amazon.in/dp/B09XS7JWHH',
      mode: 'sample',
      reviewLimit: 20,
      idempotencyKey: 'fi-idem-stagehand-dedup-1',
    };

    const first = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send(payload)
      .expect(201);

    const second = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send(payload)
      .expect(201);

    expect(second.body.jobId).toBe(first.body.jobId);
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

  it(
    'executes full NestJS pipeline through Stagehand local Chromium fixture and records browser telemetry & checkpoints',
    { timeout: 60000 },
    async () => {
      const http = app.getHttpServer();
      const fixtureServer = await startFixtureHtmlServer();
      const pipelineRunner = app.get(PipelineRunnerService);
      pipelineRunner.configureStagehandFixtureOrigin(fixtureServer.origin);

      try {
        const user = authService.localSignUp({
          email: 'sh-api@example.com',
          password: 'Password123!',
        });
        const admin = authService.localSignUp({
          email: 'sh-admin@example.com',
          password: 'AdminPassword123!',
          role: 'admin',
        });

        const now = new Date().toISOString();
        const productId = store.newId();
        const listingId = store.newId();
        const jobId = store.newId();

        store.mutateLocalState((s) => {
          s.products.push({
            id: productId,
            name: 'Stagehand API Integration Headphones',
            brand: 'AudioSample',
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
            canonical_url: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
            country_code: 'IN',
            currency: 'INR',
            last_scraped_at: null,
            created_at: now,
          });
          s.analysisJobs.push({
            id: jobId,
            user_id: user.user.userId,
            product_listing_id: listingId,
            status: 'QUEUED',
            progress: 0,
            mode: 'standard',
            requested_review_limit: 10,
            collected_review_count: 0,
            qualified_review_count: 0,
            rejected_review_count: 0,
            error_code: null,
            error_message: null,
            idempotency_key: 'fi-stagehand-api-e2e',
            pipeline_version: 'v1.0.0',
            started_at: null,
            completed_at: null,
            created_at: now,
          });
        });

        await pipelineRunner.executeJobPipeline(jobId);

        const jobRes = await request(http)
          .get(`/api/v1/jobs/${jobId}`)
          .set('Authorization', `Bearer ${user.accessToken}`)
          .expect(200);
        expect(jobRes.body.status).toBe('COMPLETED');
        expect(jobRes.body.collected_review_count).toBe(3);

        const adminScrapingRes = await request(http)
          .get('/api/v1/admin/scraping')
          .set('Authorization', `Bearer ${admin.accessToken}`)
          .expect(200);
        expect(adminScrapingRes.body.browserSessions).toHaveLength(1);
        expect(adminScrapingRes.body.browserSessions[0].state).toBe('CLOSED');
        expect(adminScrapingRes.body.browserRuns).toHaveLength(1);
        expect(adminScrapingRes.body.scrapingPageCheckpoints).toHaveLength(2);
        expect(JSON.stringify(adminScrapingRes.body)).not.toContain('provider_session_id');
      } finally {
        pipelineRunner.configureStagehandFixtureOrigin(undefined);
        await fixtureServer.close();
      }
    },
  );
});

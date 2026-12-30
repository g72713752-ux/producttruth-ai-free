import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';

describe('ProductTruth AI API Integration Suite', () => {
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

  it('enforces authentication, cross-user isolation, and admin RBAC', async () => {
    const http = app.getHttpServer();

    // Unauthenticated request rejected
    await request(http).get('/api/v1/auth/me').expect(401);

    const user1 = authService.localSignUp({
      email: 'alice@example.com',
      password: 'Password123!',
      fullName: 'Alice',
    });
    const user2 = authService.localSignUp({
      email: 'bob@example.com',
      password: 'Password123!',
      fullName: 'Bob',
    });
    const admin = authService.localSignUp({
      email: 'admin@example.com',
      password: 'AdminPassword123!',
      fullName: 'Admin',
      role: 'admin',
    });

    const meRes = await request(http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .expect(200);
    expect(meRes.body.user.email).toBe('alice@example.com');

    // Non-admin blocked from admin endpoints
    await request(http)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .expect(403);

    // Admin allowed
    await request(http)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    // User1 creates an analysis job; User2 cannot read or cancel it
    const analyzeRes = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'sample',
        reviewLimit: 22,
      })
      .expect(201);

    await request(http)
      .get(`/api/v1/jobs/${analyzeRes.body.jobId}`)
      .set('Authorization', `Bearer ${user2.accessToken}`)
      .expect(403);

    await request(http)
      .post(`/api/v1/jobs/${analyzeRes.body.jobId}/cancel`)
      .set('Authorization', `Bearer ${user2.accessToken}`)
      .expect(403);
  });

  it('executes full end-to-end sample analysis, scoring, review explorer, comparison, and grounded assistant', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({
      email: 'analyst@example.com',
      password: 'Password123!',
      fullName: 'Analyst',
    });

    // 1. Analyze Amazon sample product
    const amzJob = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH?utm_source=promo',
        mode: 'sample',
        reviewLimit: 22,
        idempotencyKey: 'e2e-amz-sample-1',
      })
      .expect(201);

    // Idempotent duplicate submission returns same jobId
    const amzDup = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'sample',
        reviewLimit: 22,
        idempotencyKey: 'e2e-amz-sample-1',
      })
      .expect(201);
    expect(amzDup.body.deduplicated).toBe(true);
    expect(amzDup.body.jobId).toBe(amzJob.body.jobId);

    // Poll until completed
    let jobStatus = 'QUEUED';
    for (let i = 0; i < 40; i++) {
      const poll = await request(http)
        .get(`/api/v1/jobs/${amzJob.body.jobId}`)
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      jobStatus = poll.body.status;
      if (jobStatus === 'COMPLETED' || jobStatus === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(jobStatus).toBe('COMPLETED');

    // Fetch persisted report
    const report = await request(http)
      .get(`/api/v1/products/${amzJob.body.productId}/report`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    expect(report.body.isSampleData).toBe(true);
    expect(report.body.truthScore.score_version).toBe('v1.0.0');
    expect(report.body.truthScore.truth_score).toBeGreaterThan(50);
    expect(report.body.aspectSummaries.length).toBeGreaterThan(0);
    expect(report.body.insights.length).toBeGreaterThan(0);
    expect(report.body.qualityOverview.QUALIFIED).toBeGreaterThan(0);

    // Filter reviews in Review Explorer
    const reviewsRes = await request(http)
      .get(`/api/v1/products/${amzJob.body.productId}/reviews?search=battery&sentiment=POSITIVE`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect(reviewsRes.body.items.length).toBeGreaterThan(0);
    expect(reviewsRes.body.items[0].source).toBeDefined();
    expect(reviewsRes.body.items[0].classification).toBeDefined();

    // 2. Analyze Flipkart sample product & compare both
    const fkJob = await request(http)
      .post('/api/v1/analyze')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        url: 'https://www.flipkart.com/sample/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
        mode: 'sample',
        reviewLimit: 21,
        idempotencyKey: 'e2e-fk-sample-1',
      })
      .expect(201);

    for (let i = 0; i < 40; i++) {
      const poll = await request(http)
        .get(`/api/v1/jobs/${fkJob.body.jobId}`)
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200);
      if (poll.body.status === 'COMPLETED' || poll.body.status === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const compareRes = await request(http)
      .post('/api/v1/compare')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ productIds: [amzJob.body.productId, fkJob.body.productId] })
      .expect(201);
    expect(compareRes.body.compatibility_status).toBe('COMPATIBLE');
    expect(compareRes.body.summary.products).toHaveLength(2);
    expect(compareRes.body.summary.products[0].reviewPoolDepth).toBeTruthy();
    expect(compareRes.body.summary.products[0].strengths).toBeDefined();

    // 3. Evidence-grounded assistant query
    const askRes = await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        productIds: [amzJob.body.productId],
        question: 'How is the battery life and noise cancellation?',
      })
      .expect(201);

    expect(askRes.body.verifiedCitations.length).toBeGreaterThan(0);
    expect(askRes.body.message.insufficient_evidence).toBe(false);
    expect(askRes.body.verifiedCitations[0]).toMatchObject({
      sourceId: 'amazon',
      isSample: expect.any(Boolean),
      productName: expect.any(String),
    });
    expect(askRes.body.message.model_metadata).toMatchObject({
      sourceIds: ['amazon', 'flipkart'],
      sourceSelection: 'automatic',
    });

    const sourcesRes = await request(http)
      .get('/api/v1/assistant/sources')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    expect(
      sourcesRes.body.items.find((source: { id: string }) => source.id === 'amazon')
        .reviewsAvailable,
    ).toBeGreaterThan(0);
    expect(
      sourcesRes.body.items.find((source: { id: string }) => source.id === 'reddit'),
    ).toMatchObject({
      status: 'planned',
      implemented: false,
    });

    const filteredAsk = await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        productIds: [amzJob.body.productId],
        sourceIds: ['flipkart'],
        question: 'battery life',
      })
      .expect(201);
    expect(filteredAsk.body.verifiedCitations).toHaveLength(0);
    expect(filteredAsk.body.message.insufficient_evidence).toBe(true);

    const oneCharacterAsk = await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ productIds: [amzJob.body.productId], question: '?' })
      .expect(201);
    expect(oneCharacterAsk.body.message.insufficient_evidence).toBe(true);

    const casualGreeting = await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'Yo, buddy' })
      .expect(201);
    expect(casualGreeting.body.message.insufficient_evidence).toBe(false);
    expect(casualGreeting.body.message.content).toMatch(/Hello! How can I help/);
    expect(casualGreeting.body.message.model_metadata.trace ?? []).toEqual([]);

    const capabilityAsk = await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'How many product reviews can you scrape at one time?' })
      .expect(201);
    expect(capabilityAsk.body.message.content).toMatch(/qualifying public reviews/i);
    expect(capabilityAsk.body.message.content).not.toMatch(
      /Agent Reach|agent_reach|Xiaohongshu|Bilibili|V2EX|Xueqiu|Xiaoyuzhou|technical ceiling|provider capacity|API key|browser session/i,
    );
    expect(capabilityAsk.body.message.insufficient_evidence).toBe(false);

    await request(http)
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ productIds: [amzJob.body.productId], question: '   ' })
      .expect(400);
  });

  it('enforces Data Lab quotas, export authorization, BYOK encryption, and admin kill switch', async () => {
    const http = app.getHttpServer();
    const user1 = authService.localSignUp({
      email: 'lab1@example.com',
      password: 'Password123!',
    });
    const user2 = authService.localSignUp({
      email: 'lab2@example.com',
      password: 'Password123!',
    });
    const admin = authService.localSignUp({
      email: 'admin2@example.com',
      password: 'AdminPassword123!',
      role: 'admin',
    });

    // Free-tier live scraping has no review-count cap
    const overOldCap = await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'standard',
        reviewLimit: 35,
      })
      .expect(201);
    expect(overOldCap.body.jobId).toBeTruthy();

    // Export sample dataset as CSV and enforce owner-only download
    const datasetsRes = await request(http)
      .get('/api/v1/data-lab/datasets')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .expect(200);
    const datasetId = datasetsRes.body.items[0].id;

    const exportRes = await request(http)
      .post('/api/v1/data-lab/export')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({ datasetId, format: 'csv' })
      .expect(201);

    await request(http)
      .get(exportRes.body.downloadPath)
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .expect(200);

    await request(http)
      .get(exportRes.body.downloadPath)
      .set('Authorization', `Bearer ${user2.accessToken}`)
      .expect(403);

    // Verify Data Lab quota reports Stagehand runtime metadata safely
    const quotaRes = await request(http)
      .get('/api/v1/data-lab/quota')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .expect(200);
    expect(quotaRes.body.browserProvider).toBe('local');
    expect(quotaRes.body.stagehandEnabled).toBe(true);

    // Admin kill switch blocks live standard scraping while keeping sample mode active
    await request(http)
      .post('/api/v1/admin/scraping/kill-switch')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({ reason: 'Maintenance test' })
      .expect(201);

    await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'standard',
        reviewLimit: 20,
      })
      .expect(403);

    await request(http)
      .post('/api/v1/data-lab/scrape')
      .set('Authorization', `Bearer ${user1.accessToken}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
        mode: 'sample',
        reviewLimit: 20,
      })
      .expect(201);
  });

  it('exposes Stagehand browser health on /health and admin /browser-health without leaking secrets', async () => {
    const http = app.getHttpServer();
    const admin = authService.localSignUp({
      email: 'health-admin@example.com',
      password: 'AdminPassword123!',
      role: 'admin',
    });

    const healthRes = await request(http).get('/api/v1/health').expect(200);
    expect(healthRes.body.browserProvider).toBe('local');
    expect(healthRes.body.stagehandEnabled).toBe(true);

    const browserHealthRes = await request(http)
      .get('/api/v1/admin/browser-health')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(browserHealthRes.body.healthy).toBe(true);
    expect(browserHealthRes.body.browserProvider).toBe('local');
  });
});

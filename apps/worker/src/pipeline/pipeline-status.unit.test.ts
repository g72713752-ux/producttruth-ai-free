import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '@producttruth/config';
import type { AnalysisJobRow, ProductListingRow, ProductRow } from '@producttruth/database-types';
import { createLogger } from '@producttruth/logger';
import type { ScrapingProvider } from '@producttruth/scraping-contracts';
import {
  executeAnalysisPipeline,
  resolveFinalJobStatus,
  type IPipelineExecutionBackend,
} from './index.js';

function makeProvider(items: Record<string, unknown>[]): ScrapingProvider {
  return {
    name: 'test-provider',
    validateInput: async () => undefined,
    start: async () => ({
      runId: 'test-run',
      provider: 'test-provider',
      actorId: 'test-actor',
      datasetId: 'test-dataset',
      status: 'SUCCEEDED',
      startedAt: new Date().toISOString(),
      estimatedCostUsd: 0,
    }),
    getRunStatus: async (runId) => ({
      runId,
      datasetId: 'test-dataset',
      status: 'SUCCEEDED',
      finishedAt: new Date().toISOString(),
      actualCostUsd: 0,
      currency: 'USD',
    }),
    getDatasetItems: async (datasetId) => ({
      datasetId,
      items,
      nextCursor: null,
      totalCount: items.length,
    }),
    cancel: async () => undefined,
    healthCheck: async () => ({
      provider: 'test-provider',
      healthy: true,
      message: 'ok',
      checkedAt: new Date().toISOString(),
    }),
  };
}

function makeBackend() {
  const now = new Date().toISOString();
  const userId = randomUUID();
  const productId = randomUUID();
  const listingId = randomUUID();
  const jobId = randomUUID();
  const job: AnalysisJobRow = {
    id: jobId,
    user_id: userId,
    product_listing_id: listingId,
    status: 'QUEUED',
    progress: 0,
    mode: 'sample',
    requested_review_limit: 5,
    collected_review_count: 0,
    qualified_review_count: 0,
    rejected_review_count: 0,
    error_code: null,
    error_message: null,
    idempotency_key: `idem-${jobId}`,
    pipeline_version: 'v1.0.0',
    started_at: null,
    completed_at: null,
    created_at: now,
  };
  const listing: ProductListingRow = {
    id: listingId,
    product_id: productId,
    marketplace: 'amazon',
    external_product_id: 'B09XS7JWHH',
    canonical_url: 'https://www.amazon.in/dp/B09XS7JWHH',
    country_code: 'IN',
    currency: 'INR',
    last_scraped_at: null,
    created_at: now,
  };
  const product: ProductRow = {
    id: productId,
    name: 'Test Product',
    brand: null,
    category: 'electronics',
    description: null,
    image_url: null,
    created_at: now,
    updated_at: now,
  };

  const backend: IPipelineExecutionBackend = {
    mode: 'supabase',
    newId: () => randomUUID(),
    getAnalysisJob: async () => ({ ...job }),
    updateAnalysisJob: async (_id, patch) => {
      Object.assign(job, patch);
    },
    getProductListing: async () => listing,
    getProduct: async () => product,
    updateProductMetadata: async () => undefined,
    persistScrapingTelemetry: async () => undefined,
    insertRawDatasetFile: async () => undefined,
    upsertReviewsIdempotently: async (_listingId, rows) => ({
      idMap: new Map(rows.map((row) => [row.id, row.id])),
      insertedCount: rows.length,
      deduplicatedCount: 0,
    }),
    persistIntelligenceAndTruthScore: async () => undefined,
    recordLiveUsage: async () => undefined,
  };

  return { backend, job, jobId };
}

describe('Final job status resolution', () => {
  it('returns PARTIAL when no raw or accepted reviews remain', () => {
    expect(resolveFinalJobStatus(0, 0)).toBe('PARTIAL');
    expect(resolveFinalJobStatus(5, 0)).toBe('PARTIAL');
    expect(resolveFinalJobStatus(5, 3)).toBe('COMPLETED');
    expect(resolveFinalJobStatus(1, 1)).toBe('COMPLETED');
  });

  it('transitions a job to PARTIAL when scrape returns zero items', async () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_PROVIDER: 'mock' });
    const logger = createLogger({ service: 'status-test', level: 'error' });
    const { backend, jobId } = makeBackend();
    const result = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Browser module should not be needed for this test');
      },
      scrapingProviderOverride: makeProvider([]),
    });
    expect(result.status).toBe('PARTIAL');
    expect((await backend.getAnalysisJob(jobId))?.status).toBe('PARTIAL');
  });

  it('transitions a job to PARTIAL when all raw items are rejected by normalization', async () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_PROVIDER: 'mock' });
    const logger = createLogger({ service: 'status-test', level: 'error' });
    const { backend, jobId } = makeBackend();
    const result = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Browser module should not be needed for this test');
      },
      scrapingProviderOverride: makeProvider([
        // Missing content + invalid rating -> rejected by normalizer
        { title: '', text: '', rating: 99, ratingScale: 5 },
      ]),
    });
    expect(result.status).toBe('PARTIAL');
    expect((await backend.getAnalysisJob(jobId))?.status).toBe('PARTIAL');
  });

  it('transitions a job to COMPLETED when at least one review is accepted', async () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_PROVIDER: 'mock' });
    const logger = createLogger({ service: 'status-test', level: 'error' });
    const { backend, jobId } = makeBackend();
    const result = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Browser module should not be needed for this test');
      },
      scrapingProviderOverride: makeProvider([
        {
          reviewId: 'R-STATUS-1',
          rating: 5,
          ratingScale: 5,
          title: 'Excellent headphones',
          text: 'Great battery life, comfortable earcups, and clear sound quality.',
          reviewDate: '2026-12-01T00:00:00.000Z',
          productExternalId: 'B09XS7JWHH',
          productName: 'Test Product',
          isSample: true,
        },
      ]),
    });
    expect(result.status).toBe('COMPLETED');
    expect((await backend.getAnalysisJob(jobId))?.status).toBe('COMPLETED');
  });
});

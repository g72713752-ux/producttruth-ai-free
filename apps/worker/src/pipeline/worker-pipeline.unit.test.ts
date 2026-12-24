import { randomUUID } from 'node:crypto';
import { UnrecoverableError, type Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '@producttruth/config';
import type { AnalysisJobRow } from '@producttruth/database-types';
import { createLogger } from '@producttruth/logger';
import { QUEUE_NAMES } from '@producttruth/shared-contracts';
import {
  AnalysisJobPayloadSchema,
  createWorkerQueueHandler,
  DirectScrapePayloadSchema,
} from '../main.js';
import {
  assertValidJobTransition,
  executeAnalysisPipeline,
  isNonRetryablePipelineError,
  isRecoverableMidFlightStatus,
  resolvePipelineAIProvider,
  type IPipelineExecutionBackend,
} from './index.js';

describe('Standalone Worker Payload Contract & Pipeline Execution', () => {
  it('validates { analysisJobId: uuid } and direct scrape schemas accurately', () => {
    const validId = randomUUID();
    expect(AnalysisJobPayloadSchema.safeParse({ analysisJobId: validId }).success).toBe(true);
    expect(AnalysisJobPayloadSchema.safeParse({ analysisJobId: 'not-a-uuid' }).success).toBe(false);
    expect(AnalysisJobPayloadSchema.safeParse({}).success).toBe(false);

    expect(
      DirectScrapePayloadSchema.safeParse({
        marketplace: 'amazon',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      }).success,
    ).toBe(true);
  });

  it('throws UnrecoverableError for malformed payloads or missing Supabase backend', async () => {
    const config = loadConfig();
    const logger = createLogger({ service: 'worker-unit-test' });
    const handler = createWorkerQueueHandler({
      config,
      logger,
      browserModule: null,
      supabaseBackend: null,
    });

    await expect(
      handler(QUEUE_NAMES.PRODUCT_SCRAPE, { id: 'j1', data: { invalid: true } } as unknown as Job),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    await expect(
      handler(QUEUE_NAMES.PRODUCT_SCRAPE, {
        id: 'j2',
        data: { analysisJobId: randomUUID() },
      } as unknown as Job),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('skips terminal jobs idempotently and allows mid-flight recovery reset cleanly', async () => {
    const config = loadConfig();
    const logger = createLogger({ service: 'pipeline-unit-test' });
    const jobId = randomUUID();
    const terminalJob: AnalysisJobRow = {
      id: jobId,
      user_id: randomUUID(),
      product_listing_id: randomUUID(),
      status: 'COMPLETED',
      progress: 100,
      mode: 'sample',
      requested_review_limit: 20,
      collected_review_count: 20,
      qualified_review_count: 18,
      rejected_review_count: 2,
      error_code: null,
      error_message: null,
      idempotency_key: 'idem-1',
      pipeline_version: 'v1.0.0',
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };

    const updateSpy = vi.fn();
    const backend: IPipelineExecutionBackend = {
      mode: 'supabase',
      newId: () => randomUUID(),
      getAnalysisJob: async () => terminalJob,
      updateAnalysisJob: updateSpy,
      getProductListing: async () => null,
      getProduct: async () => null,
      updateProductMetadata: async () => undefined,
      persistScrapingTelemetry: async () => undefined,
      insertRawDatasetFile: async () => undefined,
      upsertReviewsIdempotently: async () => ({
        idMap: new Map(),
        insertedCount: 0,
        deduplicatedCount: 0,
      }),
      persistIntelligenceAndTruthScore: async () => undefined,
      recordLiveUsage: async () => undefined,
    };

    const res = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Should not initialize Hermes browser for already COMPLETED job');
      },
    });

    expect(res.skipped).toBe(true);
    expect(res.status).toBe('COMPLETED');
    expect(updateSpy).not.toHaveBeenCalled();

    expect(isRecoverableMidFlightStatus('ANALYZING')).toBe(true);
    expect(isRecoverableMidFlightStatus('COMPLETED')).toBe(false);
    expect(isRecoverableMidFlightStatus('QUEUED')).toBe(false);
    expect(() => assertValidJobTransition('ANALYZING', 'SCORING')).not.toThrow();
    expect(isNonRetryablePipelineError(new Error('BYOK mode is retired'))).toBe(true);
    expect(isNonRetryablePipelineError(new Error('Transient Redis timeout'))).toBe(false);
  });

  it('refuses silent MockAIProvider fallback in production or unconfigured live AI providers', () => {
    const missingLive = loadConfig({
      NODE_ENV: 'test',
      AI_PROVIDER: 'tokenrouter',
      OPENAI_API_KEY: '',
    });
    expect(() => resolvePipelineAIProvider(missingLive)).toThrow(/refusing silent MockAIProvider/i);

    const prodMock = loadConfig({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      AI_PROVIDER: 'mock',
    });
    expect(() => resolvePipelineAIProvider(prodMock)).toThrow(/forbidden in production/i);

    const withFallback = loadConfig({
      NODE_ENV: 'test',
      AI_PROVIDER: 'tokenrouter',
      OPENAI_API_KEY: 'sk-primary-test',
      AI_FALLBACK_PROVIDER: 'openai',
      AI_FALLBACK_API_KEY: 'sk-secondary-test',
      AI_FALLBACK_MODEL: 'gpt-4o-mini',
    });
    const resolved = resolvePipelineAIProvider(withFallback);
    expect(resolved.providerId).toBe('tokenrouter->openai-fallback');

    const sample = resolvePipelineAIProvider(withFallback, undefined, { sampleMode: true });
    expect(sample.providerId).toBe('mock');
  });
});

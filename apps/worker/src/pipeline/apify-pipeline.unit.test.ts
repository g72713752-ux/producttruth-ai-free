import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '@producttruth/config';
import type {
  AnalysisJobRow,
  BrowserRunRow,
  BrowserSessionRow,
  ProductListingRow,
  ProductRow,
  RawDatasetFileRow,
  ReviewRow,
  ScrapingPageCheckpointRow,
  ScrapingJobRow,
  ScrapingRunRow,
} from '@producttruth/database-types';
import { createLogger } from '@producttruth/logger';
import type { ScrapingProvider, ScrapingRunStatus } from '@producttruth/scraping-contracts';
import {
  executeAnalysisPipeline,
  resolveScrapingPollPolicy,
  waitForScrapingRunStatus,
  type IPipelineExecutionBackend,
} from './index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makePipelineFixture(
  mode: 'standard' | 'sample' = 'standard',
  marketplace: 'amazon' | 'flipkart' = 'flipkart',
) {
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
    mode,
    requested_review_limit: 20,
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
    marketplace,
    external_product_id: marketplace === 'amazon' ? 'B09XS7JWHH' : 'PID1234567890',
    canonical_url:
      marketplace === 'amazon'
        ? 'https://www.amazon.in/dp/B09XS7JWHH'
        : 'https://www.flipkart.com/demo/p/itm123?pid=PID1234567890',
    country_code: 'IN',
    currency: 'INR',
    last_scraped_at: null,
    created_at: now,
  };
  const product: ProductRow = {
    id: productId,
    name: 'Initial Product Name',
    brand: null,
    category: 'electronics',
    description: null,
    image_url: null,
    created_at: now,
    updated_at: now,
  };

  const captured: {
    scrapingJobs: ScrapingJobRow[];
    scrapingRuns: ScrapingRunRow[];
    browserSessions: BrowserSessionRow[];
    browserRuns: BrowserRunRow[];
    checkpoints: ScrapingPageCheckpointRow[];
    rawFiles: RawDatasetFileRow[];
    reviews: ReviewRow[];
    metadataUpdates: Array<Record<string, unknown>>;
  } = {
    scrapingJobs: [],
    scrapingRuns: [],
    browserSessions: [],
    browserRuns: [],
    checkpoints: [],
    rawFiles: [],
    reviews: [],
    metadataUpdates: [],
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
    updateProductMetadata: async (_id, patch) => {
      captured.metadataUpdates.push(patch);
      Object.assign(product, patch);
    },
    persistScrapingTelemetry: async (params) => {
      captured.scrapingJobs.push(params.scrapingJob);
      captured.scrapingRuns.push(params.scrapingRun);
      if (params.browserSession) captured.browserSessions.push(params.browserSession);
      if (params.browserRun) captured.browserRuns.push(params.browserRun);
      if (params.checkpoints) captured.checkpoints.push(...params.checkpoints);
    },
    insertRawDatasetFile: async (row) => {
      captured.rawFiles.push(row);
    },
    upsertReviewsIdempotently: async (_listingId, rows) => {
      captured.reviews.push(...rows);
      return {
        idMap: new Map(rows.map((row) => [row.id, row.id])),
        insertedCount: rows.length,
        deduplicatedCount: 0,
      };
    },
    persistIntelligenceAndTruthScore: async () => undefined,
    recordLiveUsage: async () => undefined,
  };

  return { backend, job, jobId, product, captured };
}

describe('Apify actor pipeline integration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses Apify for standard jobs when configured, caps review limit, records telemetry, and needs no browser module', async () => {
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/run/flipkart')) {
        const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(payload.results_wanted).toBe(5);
        return jsonResponse({
          runId: 'fk-live-1',
          startedAt: '2026-12-24T10:00:00.000Z',
          finishedAt: '2026-12-24T10:00:02.000Z',
          items: [
            {
              product_name: 'ADIDAS Ampligy M Running Shoes For Men',
              product_id: 'PID1234567890',
              page_product_id: 'PID1234567890',
              review_id: 'fk-review-1',
              rating: 5,
              title: 'Super!',
              review_text: 'Very good condition and original product. I am happy.',
              date: 'Apr, 2023',
              verified_purchase: true,
              helpful_count: 92,
              product_variant: 'Color: White, Size: 9',
              review_url: 'https://www.flipkart.com/reviews/PID1234567890:33?reviewId=fk-review-1',
            },
          ],
          meta: { total_items: 1 },
          error: null,
        });
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const config = loadConfig({
      NODE_ENV: 'test',
      AI_PROVIDER: 'mock',
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'http://actor.local:8090',
      APIFY_FLIPKART_ACTOR_ID: 'fk-actor-configured',
      APIFY_MAX_REVIEWS_PER_PRODUCT: '5',
    });
    const { backend, jobId, captured } = makePipelineFixture('standard', 'flipkart');
    const logger = createLogger({ service: 'apify-pipeline-test', level: 'error' });

    const result = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Browser module must not be required for Apify provider');
      },
    });

    expect(result.status).toBe('COMPLETED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captured.scrapingJobs[0]?.provider).toBe('apify');
    expect(captured.scrapingRuns[0]).toMatchObject({
      provider: 'apify',
      actor_id: 'fk-actor-configured',
      actor_run_id: 'fk-live-1',
      estimated_cost: 0,
      actual_cost: 0,
      currency: 'USD',
    });
    expect(captured.browserSessions).toHaveLength(0);
    expect(captured.browserRuns).toHaveLength(0);
    expect(captured.checkpoints).toHaveLength(0);
    expect(captured.rawFiles[0]).toMatchObject({
      provider: 'apify',
      actor_id: 'fk-actor-configured',
      is_sample: false,
    });
    expect(captured.reviews).toHaveLength(1);
    expect(captured.reviews[0]).toMatchObject({
      source_review_id: 'fk-review-1',
      rating: 5,
      title: 'Super!',
      review_text: 'Very good condition and original product. I am happy.',
      review_date: '2023-04-01T00:00:00.000Z',
      verified_purchase: true,
      helpful_votes: 92,
      variant: 'Color: White, Size: 9',
      source_url: 'https://www.flipkart.com/reviews/PID1234567890:33?reviewId=fk-review-1',
      is_sample: false,
    });
    expect(captured.metadataUpdates.at(-1)).toMatchObject({
      name: 'ADIDAS Ampligy M Running Shoes For Men',
    });
  });

  it('marks Amazon sign-in gate error items as PARTIAL with a clear message and zero reviews', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/api/run/amazon')) {
          return jsonResponse({
            runId: 'amz-signin-1',
            items: [
              {
                error: 'no_results_found',
                errorDescription:
                  'Amazon hides customer reviews from logged-out sessions (sign-in gate). Provide a logged-in Amazon Cookie header via amazonCookie / AMAZON_COOKIE to scrape individual reviews.',
                input: 'https://www.amazon.in/dp/B09XS7JWHH',
                url: 'https://www.amazon.in/dp/B09XS7JWHH',
              },
            ],
            meta: { entries: [{ sign_in_required: true }] },
            error: null,
          });
        }
        return jsonResponse({ detail: 'not found' }, 404);
      }),
    );

    const config = loadConfig({
      NODE_ENV: 'test',
      AI_PROVIDER: 'mock',
      SCRAPING_PROVIDER: 'apify',
      APIFY_ACTOR_SERVICE_URL: 'http://actor.local:8090',
    });
    const { backend, job, jobId, captured } = makePipelineFixture('standard', 'amazon');
    const logger = createLogger({ service: 'apify-pipeline-test', level: 'error' });

    const result = await executeAnalysisPipeline({
      analysisJobId: jobId,
      backend,
      config,
      logger,
      getBrowserModule: async () => {
        throw new Error('Browser module must not be required for Apify provider');
      },
    });

    expect(result.status).toBe('PARTIAL');
    expect(job.status).toBe('PARTIAL');
    expect(job.error_code).toBe('AMAZON_SIGN_IN_REQUIRED');
    expect(job.error_message).toMatch(/sign-in gate/i);
    expect(job.error_message).toMatch(/No review evidence was synthesized/i);
    expect(captured.reviews).toHaveLength(0);
    expect(captured.rawFiles[0]?.provider).toBe('apify');
    expect(captured.scrapingRuns[0]?.provider).toBe('apify');
    expect(captured.browserSessions).toHaveLength(0);
  });

  it('resolves provider-aware polling policy and waits using the configured interval/timeout', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      APIFY_POLL_INTERVAL_MS: '250',
      APIFY_POLL_TIMEOUT_MS: '5000',
      APIFY_MAX_DURATION_MS: '4000',
    });
    const apifyPolicy = resolveScrapingPollPolicy('apify', config);
    expect(apifyPolicy).toEqual({ intervalMs: 250, timeoutMs: 4000, maxAttempts: 16 });
    const browserPolicy = resolveScrapingPollPolicy('hermes-browser', config);
    expect(browserPolicy.timeoutMs).toBe(config.BROWSER_JOB_TIMEOUT_MS);

    let statusCalls = 0;
    const provider: ScrapingProvider = {
      name: 'apify',
      validateInput: async () => undefined,
      start: async () => {
        throw new Error('not used');
      },
      getRunStatus: async (runId): Promise<ScrapingRunStatus> => {
        statusCalls++;
        return {
          runId,
          datasetId: 'ds-1',
          status: statusCalls < 3 ? 'RUNNING' : 'SUCCEEDED',
          finishedAt: statusCalls < 3 ? null : new Date().toISOString(),
          actualCostUsd: 0,
          currency: 'USD',
        };
      },
      getDatasetItems: async (datasetId) => ({
        datasetId,
        items: [],
        nextCursor: null,
        totalCount: 0,
      }),
      cancel: async () => undefined,
      healthCheck: async () => ({
        provider: 'apify',
        healthy: true,
        message: 'ok',
        checkedAt: new Date().toISOString(),
      }),
    };
    const slept: number[] = [];
    const result = await waitForScrapingRunStatus({
      provider,
      runId: 'run-1',
      config,
      isCancelled: () => false,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(result.timedOut).toBe(false);
    expect(result.status.status).toBe('SUCCEEDED');
    expect(statusCalls).toBe(3);
    expect(slept).toEqual([250, 250]);
  });
});

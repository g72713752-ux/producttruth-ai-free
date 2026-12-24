import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Json, ReviewRow } from '@producttruth/database-types';
import { SupabasePipelineBackend } from './supabase-pipeline-backend.js';

function makeReviewRow(params: {
  listingId: string;
  candidateId: string;
  sourceReviewId: string | null;
  contentHash: string;
}): ReviewRow {
  const now = new Date().toISOString();
  return {
    id: params.candidateId,
    product_listing_id: params.listingId,
    source_review_id: params.sourceReviewId,
    rating: 5,
    rating_scale: 5,
    title: 'Great product',
    review_text: 'Works exactly as described',
    review_date: now,
    verified_purchase: true,
    helpful_votes: 1,
    variant: null,
    source_url: null,
    content_hash: params.contentHash,
    raw_dataset_file_id: null,
    is_sample: false,
    scraped_at: now,
    created_at: now,
  };
}

function makeAtomicFakeRpcClient() {
  const stored: ReviewRow[] = [];
  let tail: Promise<void> = Promise.resolve();

  const withLock = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    stored,
    client: {
      rpc: (
        fn: string,
        args: { p_product_listing_id: string; p_rows: Json },
      ): Promise<{ data: unknown; error: { message: string } | null }> => {
        if (fn !== 'upsert_reviews_idempotently') {
          return Promise.resolve({ data: null, error: { message: `Unexpected RPC ${fn}` } });
        }
        return withLock(async () => {
          // Yield to force overlap between concurrent callers before commit.
          await new Promise((resolve) => setTimeout(resolve, 10));
          const rows = args.p_rows as unknown as ReviewRow[];
          const data: Array<{ candidate_id: string; review_id: string; inserted: boolean }> = [];
          for (const candidate of rows) {
            const existing = stored.find(
              (row) =>
                row.product_listing_id === args.p_product_listing_id &&
                (row.id === candidate.id ||
                  (candidate.source_review_id !== null &&
                    row.source_review_id === candidate.source_review_id) ||
                  row.content_hash === candidate.content_hash),
            );
            if (existing) {
              data.push({
                candidate_id: candidate.id,
                review_id: existing.id,
                inserted: false,
              });
            } else {
              stored.push(candidate);
              data.push({ candidate_id: candidate.id, review_id: candidate.id, inserted: true });
            }
          }
          return { data, error: null };
        });
      },
    },
  };
}

describe('SupabasePipelineBackend atomic review upsert', () => {
  it('handles concurrent calls for identical reviews without duplicate rows', async () => {
    const fake = makeAtomicFakeRpcClient();
    const backend = new SupabasePipelineBackend(fake.client as never);
    const listingId = randomUUID();

    const logical = [
      { sourceReviewId: 'R-1', contentHash: 'hash-1' },
      { sourceReviewId: null, contentHash: 'hash-2' },
      { sourceReviewId: 'R-3', contentHash: 'hash-3' },
    ];
    const batchA = logical.map((item) =>
      makeReviewRow({
        listingId,
        candidateId: randomUUID(),
        sourceReviewId: item.sourceReviewId,
        contentHash: item.contentHash,
      }),
    );
    const batchB = logical.map((item) =>
      makeReviewRow({
        listingId,
        candidateId: randomUUID(),
        sourceReviewId: item.sourceReviewId,
        contentHash: item.contentHash,
      }),
    );

    const [resA, resB] = await Promise.all([
      backend.upsertReviewsIdempotently(listingId, batchA),
      backend.upsertReviewsIdempotently(listingId, batchB),
    ]);

    expect(fake.stored).toHaveLength(3);
    expect(new Set(fake.stored.map((row) => row.content_hash)).size).toBe(3);
    expect(resA.insertedCount + resB.insertedCount).toBe(3);
    expect(resA.deduplicatedCount + resB.deduplicatedCount).toBe(3);
    for (const item of batchA) {
      const mappedA = resA.idMap.get(item.id);
      expect(mappedA).toBeTruthy();
      expect(fake.stored.some((row) => row.id === mappedA)).toBe(true);
    }
    for (let i = 0; i < logical.length; i++) {
      expect(resA.idMap.get(batchA[i]!.id)).toBe(resB.idMap.get(batchB[i]!.id));
    }
  });

  it('propagates RPC errors instead of silently succeeding', async () => {
    const backend = new SupabasePipelineBackend({
      rpc: async () => ({ data: null, error: { message: 'deadlock detected', code: '40P01' } }),
    } as never);
    await expect(
      backend.upsertReviewsIdempotently('listing-1', [
        makeReviewRow({
          listingId: 'listing-1',
          candidateId: randomUUID(),
          sourceReviewId: 'R-1',
          contentHash: 'hash-1',
        }),
      ]),
    ).rejects.toThrow(/upsert_reviews_idempotently.*deadlock detected/i);
  });
});

function makeAtomicUsageFakeRpcClient() {
  const ledger = new Map<string, { analysisJobId: string; provider: string; units: number }>();
  const usage = new Map<string, { productsScrapedToday: number; reviewsScrapedToday: number }>();
  let tail: Promise<void> = Promise.resolve();
  const withLock = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    ledger,
    usage,
    client: {
      rpc: (
        fn: string,
        args: {
          p_user_id: string;
          p_analysis_job_id: string;
          p_provider: string;
          p_reviews_count: number;
          p_estimated_cost_usd: number;
          p_actual_cost_usd: number | null;
          p_usage_date: string;
        },
      ): Promise<{ data: boolean | null; error: { message: string } | null }> => {
        if (fn !== 'record_live_usage') {
          return Promise.resolve({ data: null, error: { message: `Unexpected RPC ${fn}` } });
        }
        return withLock(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const ledgerKey = `${args.p_analysis_job_id}:scraping_reviews`;
          if (ledger.has(ledgerKey)) {
            return { data: false, error: null };
          }
          ledger.set(ledgerKey, {
            analysisJobId: args.p_analysis_job_id,
            provider: args.p_provider,
            units: args.p_reviews_count,
          });
          const usageKey = `${args.p_user_id}:${args.p_usage_date}`;
          const row = usage.get(usageKey) ?? {
            productsScrapedToday: 0,
            reviewsScrapedToday: 0,
          };
          row.productsScrapedToday += 1;
          row.reviewsScrapedToday += Math.max(0, args.p_reviews_count);
          usage.set(usageKey, row);
          return { data: true, error: null };
        });
      },
    },
  };
}

describe('SupabasePipelineBackend atomic live usage accounting', () => {
  it('deduplicates concurrent recordLiveUsage calls for the same job', async () => {
    const fake = makeAtomicUsageFakeRpcClient();
    const backend = new SupabasePipelineBackend(fake.client as never);
    const userId = randomUUID();
    const analysisJobId = randomUUID();

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        backend.recordLiveUsage({
          userId,
          analysisJobId,
          provider: 'hermes-browser',
          reviewsCount: 5,
          estimatedCostUsd: 0,
          actualCostUsd: null,
        }),
      ),
    );
    expect(results).toHaveLength(8);
    expect(fake.ledger.size).toBe(1);
    expect(fake.usage.size).toBe(1);
    expect(fake.usage.values().next().value).toEqual({
      productsScrapedToday: 1,
      reviewsScrapedToday: 5,
    });
  });

  it('does not lose increments for concurrent completions of different jobs', async () => {
    const fake = makeAtomicUsageFakeRpcClient();
    const backend = new SupabasePipelineBackend(fake.client as never);
    const userId = randomUUID();

    await Promise.all(
      Array.from({ length: 10 }, () =>
        backend.recordLiveUsage({
          userId,
          analysisJobId: randomUUID(),
          provider: 'hermes-browser',
          reviewsCount: 2,
          estimatedCostUsd: 0.01,
          actualCostUsd: 0.01,
        }),
      ),
    );

    expect(fake.ledger.size).toBe(10);
    expect(fake.usage.size).toBe(1);
    expect(fake.usage.values().next().value).toEqual({
      productsScrapedToday: 10,
      reviewsScrapedToday: 20,
    });
  });

  it('propagates record_live_usage RPC failures', async () => {
    const backend = new SupabasePipelineBackend({
      rpc: async () => ({ data: null, error: { message: 'connection reset', code: '08006' } }),
    } as never);
    await expect(
      backend.recordLiveUsage({
        userId: randomUUID(),
        analysisJobId: randomUUID(),
        provider: 'hermes-browser',
        reviewsCount: 1,
        estimatedCostUsd: 0,
      }),
    ).rejects.toThrow(/record_live_usage.*connection reset/i);
  });
});

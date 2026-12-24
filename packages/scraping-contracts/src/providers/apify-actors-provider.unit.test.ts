import { describe, expect, it, vi } from 'vitest';
import {
  APIFY_AMAZON_ACTOR_ID,
  APIFY_FLIPKART_ACTOR_ID,
  ApifyActorsScrapingProvider,
  type ScrapingProvider,
} from '../index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('ApifyActorsScrapingProvider', () => {
  it('checks /health and /api/actors and reports Apify provider health', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/health'))
        return jsonResponse({ ok: true, actors: ['flipkart', 'amazon'] });
      if (url.endsWith('/api/actors')) {
        return jsonResponse({
          actors: {
            flipkart: { id: 'flipkart-reviews-scraper', sourceActorId: APIFY_FLIPKART_ACTOR_ID },
            amazon: { id: 'amazon-reviews-scraper', sourceActorId: APIFY_AMAZON_ACTOR_ID },
          },
        });
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    const provider: ScrapingProvider = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090/',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      token: 'test-token',
    });
    const health = await provider.healthCheck();

    expect(health.provider).toBe('apify');
    expect(health.healthy).toBe(true);
    expect(health.message).toContain('http://actor.local:8090');
    expect(requests.map((r) => r.url)).toEqual([
      'http://actor.local:8090/health',
      'http://actor.local:8090/api/actors',
    ]);
    expect((requests[0]?.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-token',
    );
  });

  it('reports unhealthy when the actor service is unreachable or missing configured actors', async () => {
    const unreachable = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      fetchImpl: (async () => {
        throw new Error('connect ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    const unhealthy = await unreachable.healthCheck();
    expect(unhealthy.healthy).toBe(false);
    expect(unhealthy.message).toMatch(/unreachable/i);

    const missingActor = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      fetchImpl: (async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/health')) return jsonResponse({ ok: true });
        return jsonResponse({
          actors: { flipkart: { sourceActorId: APIFY_FLIPKART_ACTOR_ID } },
        });
      }) as unknown as typeof fetch,
    });
    const missing = await missingActor.healthCheck();
    expect(missing.healthy).toBe(false);
    expect(missing.message).toContain(APIFY_AMAZON_ACTOR_ID);
  });

  it('runs the Flipkart Actor endpoint, maps payload, and serves dataset items', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/api/run/flipkart')) {
        return jsonResponse({
          runId: 'fk-run-1',
          actor: 'flipkart-reviews-scraper',
          startedAt: '2026-12-24T10:00:00.000Z',
          finishedAt: '2026-12-24T10:00:02.000Z',
          items: [
            {
              review_id: 'fk-review-1',
              rating: 5,
              title: 'Excellent shoes',
              review_text: 'Comfortable for daily runs.',
              date: 'Apr, 2023',
              verified_purchase: true,
              helpful_count: 12,
              product_variant: 'Size: 9',
              review_url: 'https://www.flipkart.com/reviews/PID:1?reviewId=fk-review-1',
              product_id: 'PID',
              page_product_id: 'PID',
              product_name: 'Demo Running Shoes',
            },
          ],
          meta: { total_items: 1 },
          error: null,
        });
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    const provider = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      flipkartActorId: 'custom-fk-actor',
      amazonActorId: 'custom-amz-actor',
      maxPagesPerRun: 7,
      proxyUrl: 'http://proxy.local:8080',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const run = await provider.start({
      marketplace: 'flipkart',
      countryCode: 'IN',
      productExternalId: 'PID',
      canonicalUrl: 'https://www.flipkart.com/demo/p/itm123?pid=PID',
      maxReviews: 2,
      idempotencyKey: 'idem-fk-1',
    });

    expect(run.provider).toBe('apify');
    expect(run.actorId).toBe('custom-fk-actor');
    expect(run.status).toBe('SUCCEEDED');
    expect(run.estimatedCostUsd).toBe(0);
    expect(run.datasetId).toBe('apify-ds-fk-run-1');

    const post = calls.find((c) => c.url.endsWith('/api/run/flipkart'));
    expect(post).toBeTruthy();
    expect(post?.init?.method).toBe('POST');
    const payload = JSON.parse(String(post?.init?.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({
      startUrl: 'https://www.flipkart.com/demo/p/itm123?pid=PID',
      results_wanted: 2,
      max_pages: 7,
      proxyConfiguration: { proxyUrl: 'http://proxy.local:8080' },
    });

    const status = await provider.getRunStatus(run.runId);
    expect(status).toMatchObject({
      status: 'SUCCEEDED',
      actualCostUsd: 0,
      currency: 'USD',
    });
    const page = await provider.getDatasetItems(run.datasetId as string);
    expect(page.totalCount).toBe(1);
    expect(page.items[0]?.review_id).toBe('fk-review-1');
    expect(page.nextCursor).toBeNull();
  });

  it('runs the Amazon Actor endpoint with configured sort and keeps error items for graceful handling', async () => {
    let postedPayload: Record<string, unknown> | undefined;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/run/amazon')) {
        postedPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({
          runId: 'amz-run-1',
          items: [
            {
              error: 'no_results_found',
              errorDescription:
                'Amazon hides customer reviews from logged-out sessions (sign-in gate).',
              input: 'https://www.amazon.com/dp/B08C1W5N87',
              url: 'https://www.amazon.com/dp/B08C1W5N87',
            },
          ],
          meta: { entries: [{ sign_in_required: true }] },
          error: null,
        });
      }
      return jsonResponse({ detail: 'not found' }, 404);
    }) as unknown as typeof fetch;

    const provider = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      amazonSort: 'recent',
      amazonProxyUrl: 'http://amazon-proxy.local:8080',
      fetchImpl,
    });

    const run = await provider.start({
      marketplace: 'amazon',
      countryCode: 'US',
      productExternalId: 'B08C1W5N87',
      canonicalUrl: 'https://www.amazon.com/dp/B08C1W5N87',
      maxReviews: 5,
      idempotencyKey: 'idem-amz-1',
    });

    expect(run.actorId).toBe(APIFY_AMAZON_ACTOR_ID);
    expect(run.status).toBe('SUCCEEDED');
    expect(postedPayload).toMatchObject({
      productUrls: [{ url: 'https://www.amazon.com/dp/B08C1W5N87' }],
      maxReviews: 5,
      sort: 'recent',
      proxyConfiguration: { proxyUrl: 'http://amazon-proxy.local:8080' },
    });
    const page = await provider.getDatasetItems(run.datasetId as string);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.error).toBe('no_results_found');
  });

  it('maps top-level actor errors to FAILED runs with an explicit message and validates input', async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        runId: 'failed-run',
        items: [],
        error: 'Flipkart blocked/rate-limited the request (HTTP 429)',
        finishedAt: '2026-12-24T10:00:00.000Z',
      })) as unknown as typeof fetch;
    const provider = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      fetchImpl,
    });

    const run = await provider.start({
      marketplace: 'flipkart',
      countryCode: 'IN',
      productExternalId: 'PID',
      canonicalUrl: 'https://www.flipkart.com/demo/p/itm123?pid=PID',
      maxReviews: 5,
      idempotencyKey: 'idem-failed',
    });
    expect(run.status).toBe('FAILED');
    expect(run.estimatedCostUsd).toBe(0);
    const status = await provider.getRunStatus(run.runId);
    expect(status.status).toBe('FAILED');
    expect(status.errorMessage).toMatch(/blocked\/rate-limited/i);

    await expect(
      provider.validateInput({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: 'not-a-url',
        maxReviews: 5,
        idempotencyKey: 'bad-url',
      }),
    ).rejects.toThrow(/valid URL/);
    await expect(
      provider.validateInput({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
        maxReviews: 0,
        idempotencyKey: 'bad-limit',
      }),
    ).rejects.toThrow(/maxReviews/);
  });

  it('throws a clear error when the actor service returns a non-2xx HTTP response', async () => {
    const provider = new ApifyActorsScrapingProvider({
      baseUrl: 'http://actor.local:8090',
      fetchImpl: (async () =>
        jsonResponse({ detail: 'actor service exploded' }, 500)) as unknown as typeof fetch,
    });
    await expect(
      provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
        maxReviews: 5,
        idempotencyKey: 'http-error',
      }),
    ).rejects.toThrow(/HTTP 500.*actor service exploded/);
  });
});

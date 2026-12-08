import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ActorConfigRegistry,
  ApifyErrorMapper,
  ApifyScrapingProvider,
  ApifyWebhookHandler,
  FixtureScrapingProvider,
} from './index.js';

const FIXTURES_DIR = resolve(process.cwd(), 'fixtures');

describe('FixtureScrapingProvider', () => {
  it('starts a run and paginates through sample Amazon reviews', async () => {
    const provider = new FixtureScrapingProvider(FIXTURES_DIR);
    const run = await provider.start({
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      maxReviews: 22,
      idempotencyKey: 'idem-001',
    });

    expect(run.provider).toBe('fixture');
    expect(run.status).toBe('SUCCEEDED');
    expect(run.datasetId).toBeTruthy();

    const page1 = await provider.getDatasetItems(run.datasetId as string);
    expect(page1.items.length).toBe(10);
    expect(page1.nextCursor).toBe('10');

    const page2 = await provider.getDatasetItems(run.datasetId as string, page1.nextCursor!);
    expect(page2.items.length).toBe(10);
    expect(page2.nextCursor).toBe('20');

    const page3 = await provider.getDatasetItems(run.datasetId as string, page2.nextCursor!);
    expect(page3.items.length).toBe(2);
    expect(page3.nextCursor).toBeNull();
  });
});

describe('ApifyScrapingProvider', () => {
  it('submits an async Actor run, reads status, and paginates dataset items', async () => {
    const registry = new ActorConfigRegistry();
    registry.register({
      marketplace: 'amazon',
      actorId: 'test-org~amazon-reviews-actor',
      qualifiedVersion: '1.2.0',
      maxItemsPerRun: 100,
      buildActorInput: ({ canonicalUrl, maxReviews }) => ({
        productUrls: [{ url: canonicalUrl }],
        maxItems: maxReviews,
      }),
    });

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (target.includes('/acts/') && target.includes('/runs')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'apify-run-123',
              actId: 'test-org~amazon-reviews-actor',
              status: 'RUNNING',
              defaultDatasetId: 'apify-ds-456',
              startedAt: '2026-12-07T00:00:00.000Z',
            },
          }),
          { status: 201 },
        );
      }
      if (target.includes('/actor-runs/apify-run-123')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'apify-run-123',
              actId: 'test-org~amazon-reviews-actor',
              status: 'SUCCEEDED',
              defaultDatasetId: 'apify-ds-456',
              finishedAt: '2026-12-07T00:01:00.000Z',
              usageTotalUsd: 0.012,
            },
          }),
          { status: 200 },
        );
      }
      if (target.includes('/datasets/apify-ds-456/items')) {
        return new Response(
          JSON.stringify([{ reviewId: 'R1', rating: 5, text: 'Great product' }]),
          {
            status: 200,
            headers: { 'x-apify-pagination-total': '1' },
          },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const provider = new ApifyScrapingProvider({
      apiToken: 'apify_test_token',
      registry,
      webhookUrl: 'https://api.example.com/api/v1/webhooks/apify',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const run = await provider.start({
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      maxReviews: 20,
      idempotencyKey: 'idem-apify-1',
    });

    expect(run.runId).toBe('apify-run-123');
    expect(run.datasetId).toBe('apify-ds-456');
    expect(run.status).toBe('RUNNING');

    const status = await provider.getRunStatus(run.runId);
    expect(status.status).toBe('SUCCEEDED');
    expect(status.actualCostUsd).toBe(0.012);

    const page = await provider.getDatasetItems('apify-ds-456');
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it('verifies webhook secret and rejects invalid payloads', () => {
    expect(
      ApifyWebhookHandler.verifySignature({
        providedSecretHeader: 'my-webhook-secret',
        expectedSecret: 'my-webhook-secret',
      }),
    ).toBe(true);

    expect(
      ApifyWebhookHandler.verifySignature({
        providedSecretHeader: 'wrong-secret',
        expectedSecret: 'my-webhook-secret',
      }),
    ).toBe(false);

    expect(() => ApifyWebhookHandler.parseAndValidate({ eventType: 'UNKNOWN' })).toThrow();
  });

  it('maps transient rate limit errors as retryable', () => {
    const mapped = ApifyErrorMapper.mapError(new Error('Apify API error 429: rate limit exceeded'));
    expect(mapped.code).toBe('APIFY_RATE_LIMITED');
    expect(mapped.retryable).toBe(true);
  });
});

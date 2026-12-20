import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FixtureScrapingProvider, type ScrapingProvider } from '../index.js';

const FIXTURES_DIR = resolve(process.cwd(), 'fixtures');

describe('FixtureScrapingProvider & ScrapingProvider contract', () => {
  it('starts a run and paginates through sample Amazon reviews', async () => {
    const provider: ScrapingProvider = new FixtureScrapingProvider(FIXTURES_DIR);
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

  it('rejects missing canonicalUrl or invalid maxReviews in validateInput', async () => {
    const provider = new FixtureScrapingProvider(FIXTURES_DIR);
    await expect(
      provider.validateInput({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: '',
        canonicalUrl: '',
        maxReviews: 10,
        idempotencyKey: 'bad-1',
      }),
    ).rejects.toThrow();
  });

  it('refuses to associate a different product with an unrelated fixture dataset', async () => {
    const provider = new FixtureScrapingProvider(FIXTURES_DIR);

    await expect(
      provider.start({
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09OTHER123',
        canonicalUrl: 'https://www.amazon.in/dp/B09OTHER123',
        maxReviews: 20,
        idempotencyKey: 'unsupported-sample',
      }),
    ).rejects.toThrow(/no matching sample dataset/i);
  });
});

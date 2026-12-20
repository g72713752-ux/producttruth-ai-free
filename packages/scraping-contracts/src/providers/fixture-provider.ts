import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  DatasetPage,
  ProviderHealth,
  ScrapingInput,
  ScrapingProvider,
  ScrapingRun,
  ScrapingRunStatus,
} from '../index.js';

interface FixtureRunRecord {
  input: ScrapingInput;
  datasetId: string;
  items: Record<string, unknown>[];
  startedAt: string;
  cancelled: boolean;
}

export const SUPPORTED_SAMPLE_PRODUCTS = [
  {
    marketplace: 'amazon',
    countryCode: 'IN',
    productExternalId: 'B09XS7JWHH',
    fixturePath: 'amazon/sony-wh1000xm5-sample.json',
  },
  {
    marketplace: 'flipkart',
    countryCode: 'IN',
    productExternalId: 'MOBGTAGPTB3VS24W',
    fixturePath: 'flipkart/nothing-phone-2a-sample.json',
  },
  {
    marketplace: 'amazon',
    countryCode: 'IN',
    productExternalId: 'B0INSUFF01',
    fixturePath: 'insufficient/low-volume-reviews.json',
  },
] as const;

export function isSupportedSampleProduct(
  product: Pick<ScrapingInput, 'marketplace' | 'countryCode' | 'productExternalId'>,
): boolean {
  return SUPPORTED_SAMPLE_PRODUCTS.some(
    (sample) =>
      sample.marketplace === product.marketplace &&
      sample.countryCode === product.countryCode &&
      sample.productExternalId === product.productExternalId,
  );
}

export class FixtureScrapingProvider implements ScrapingProvider {
  readonly name = 'fixture';
  private readonly runs = new Map<string, FixtureRunRecord>();
  private readonly datasets = new Map<string, Record<string, unknown>[]>();

  constructor(private readonly fixturesRootDir: string) {}

  async validateInput(input: ScrapingInput): Promise<void> {
    if (!input.productExternalId || !input.canonicalUrl) {
      throw new Error('FixtureScrapingProvider: productExternalId and canonicalUrl are required');
    }
    if (!isSupportedSampleProduct(input)) {
      throw new Error(
        'FixtureScrapingProvider: this product has no matching sample dataset; choose a supported demo product.',
      );
    }
    if (input.maxReviews < 1 || input.maxReviews > 500) {
      throw new Error('FixtureScrapingProvider: maxReviews must be between 1 and 500');
    }
  }

  async start(input: ScrapingInput): Promise<ScrapingRun> {
    await this.validateInput(input);

    const hash = createHash('sha256')
      .update(`${input.marketplace}:${input.productExternalId}:${input.idempotencyKey}`)
      .digest('hex')
      .slice(0, 12);

    const runId = `fix-run-${hash}`;
    const datasetId = `fix-ds-${hash}`;
    const startedAt = new Date().toISOString();

    const items = this.loadFixtureItems(input);
    this.runs.set(runId, {
      input,
      datasetId,
      items,
      startedAt,
      cancelled: false,
    });
    this.datasets.set(datasetId, items);

    return {
      runId,
      provider: this.name,
      actorId: `fixture-${input.marketplace}-actor`,
      datasetId,
      status: 'SUCCEEDED',
      startedAt,
      estimatedCostUsd: 0,
    };
  }

  async getRunStatus(runId: string): Promise<ScrapingRunStatus> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Fixture run not found: ${runId}`);
    }
    return {
      runId,
      datasetId: run.datasetId,
      status: run.cancelled ? 'ABORTED' : 'SUCCEEDED',
      finishedAt: new Date().toISOString(),
      actualCostUsd: 0,
      currency: 'USD',
    };
  }

  async getDatasetItems(datasetId: string, cursor?: string): Promise<DatasetPage> {
    const items = this.datasets.get(datasetId);
    if (!items) {
      throw new Error(`Fixture dataset not found: ${datasetId}`);
    }

    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    const pageSize = 10;
    const slice = items.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;

    return {
      datasetId,
      items: slice,
      nextCursor: nextOffset < items.length ? String(nextOffset) : null,
      totalCount: items.length,
    };
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run) {
      run.cancelled = true;
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      provider: this.name,
      healthy: true,
      message: 'FixtureScrapingProvider ready (sample data only)',
      checkedAt: new Date().toISOString(),
    };
  }

  private loadFixtureItems(input: ScrapingInput): Record<string, unknown>[] {
    const sample = SUPPORTED_SAMPLE_PRODUCTS.find(
      (candidate) =>
        candidate.marketplace === input.marketplace &&
        candidate.countryCode === input.countryCode &&
        candidate.productExternalId === input.productExternalId,
    );
    if (!sample) {
      throw new Error(
        'FixtureScrapingProvider: this product has no matching sample dataset; choose a supported demo product.',
      );
    }

    const fullPath = resolve(this.fixturesRootDir, sample.fixturePath);
    const raw = JSON.parse(readFileSync(fullPath, 'utf8')) as {
      productName?: string;
      brand?: string;
      category?: string;
      reviews?: Record<string, unknown>[];
    };

    const reviews = Array.isArray(raw.reviews) ? raw.reviews : [];
    return reviews.slice(0, input.maxReviews).map((item) => ({
      ...item,
      marketplace: input.marketplace,
      countryCode: input.countryCode,
      productExternalId: input.productExternalId,
      productName: raw.productName ?? 'Sample Product',
      brand: raw.brand ?? null,
      category: raw.category ?? null,
      sourceUrl: input.canonicalUrl,
      isSample: true,
    }));
  }
}

import type { Marketplace } from '@producttruth/shared-contracts';

export interface ScrapingInput {
  marketplace: Marketplace;
  countryCode: string;
  productExternalId: string;
  canonicalUrl: string;
  maxReviews: number;
  idempotencyKey: string;
  metadata?: Record<string, string>;
  headlessOverride?: boolean;
  captureScreenshots?: boolean;
}

export type ScrapingRunState =
  'READY' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'ABORTED';

export interface ScrapingRun {
  runId: string;
  provider: string;
  actorId: string;
  datasetId: string | null;
  status: ScrapingRunState;
  startedAt: string;
  estimatedCostUsd: number | null;
}

export interface ScrapingRunStatus {
  runId: string;
  datasetId: string | null;
  status: ScrapingRunState;
  finishedAt: string | null;
  actualCostUsd: number | null;
  currency: string | null;
  errorMessage?: string;
}

export interface DatasetPage {
  datasetId: string;
  items: Record<string, unknown>[];
  nextCursor: string | null;
  totalCount: number;
}

export interface ProviderHealth {
  provider: string;
  healthy: boolean;
  message: string;
  checkedAt: string;
}

export interface ScrapingProvider {
  readonly name: string;

  validateInput(input: ScrapingInput): Promise<void>;

  start(input: ScrapingInput): Promise<ScrapingRun>;

  getRunStatus(runId: string): Promise<ScrapingRunStatus>;

  getDatasetItems(datasetId: string, cursor?: string): Promise<DatasetPage>;

  cancel(runId: string): Promise<void>;

  healthCheck(): Promise<ProviderHealth>;
}

export interface NormalizedReview {
  marketplace: string;
  countryCode: string;
  productExternalId: string;
  reviewId?: string;
  rating?: number;
  ratingScale?: number;
  title?: string;
  text?: string;
  reviewDate?: string;
  verifiedPurchase?: boolean;
  helpfulVotes?: number;
  variant?: string;
  sourceUrl?: string;
  reviewerName?: string;
  scrapedAt: string;
  rawPayloadReference: string;
}

export * from './marketplace-resolver/index.js';
export * from './providers/index.js';
export * from './normalization/normalizers.js';
export * from './quality/quality-engine.js';

import type {
  AnalysisJobRow,
  BrowserRunRow,
  BrowserSessionRow,
  ProductAspectSummaryRow,
  ProductInsightRow,
  ProductListingRow,
  ProductRow,
  RawDatasetFileRow,
  ReviewAnalysisRow,
  ReviewAspectRow,
  ReviewQualityCheckRow,
  ReviewRow,
  ScoreSnapshotRow,
  ScrapingJobRow,
  ScrapingPageCheckpointRow,
  ScrapingRunRow,
  TruthScoreRow,
  UsageLedgerRow,
} from '@producttruth/database-types';

export interface PersistScrapingTelemetryParams {
  scrapingJob: ScrapingJobRow;
  scrapingRun: ScrapingRunRow;
  browserSession?: BrowserSessionRow;
  browserRun?: BrowserRunRow;
  checkpoints?: ScrapingPageCheckpointRow[];
}

export interface PersistIntelligenceAndTruthScoreParams {
  analysisJobId: string;
  productId: string;
  qualityChecks: ReviewQualityCheckRow[];
  reviewAnalyses: ReviewAnalysisRow[];
  reviewAspects: ReviewAspectRow[];
  aspectSummaries: ProductAspectSummaryRow[];
  insights: ProductInsightRow[];
  truthScore: TruthScoreRow;
  scoreSnapshot: ScoreSnapshotRow;
  usageEntries: UsageLedgerRow[];
}

export interface RecordLiveUsageParams {
  userId: string;
  analysisJobId: string;
  provider: string;
  reviewsCount: number;
  estimatedCostUsd: number;
  actualCostUsd?: number | null;
}

export interface IPipelineExecutionBackend {
  readonly mode: 'supabase' | 'local-memory';

  newId(): string;

  getAnalysisJob(jobId: string): Promise<AnalysisJobRow | null>;

  updateAnalysisJob(jobId: string, patch: Partial<AnalysisJobRow>): Promise<void>;

  getProductListing(listingId: string): Promise<ProductListingRow | null>;

  getProduct(productId: string): Promise<ProductRow | null>;

  updateProductMetadata(
    productId: string,
    patch: Partial<Pick<ProductRow, 'name' | 'brand' | 'category' | 'updated_at'>>,
  ): Promise<void>;

  persistScrapingTelemetry(params: PersistScrapingTelemetryParams): Promise<void>;

  insertRawDatasetFile(row: RawDatasetFileRow, rawJsonPayload?: string): Promise<void>;

  upsertReviewsIdempotently(
    listingId: string,
    rows: ReviewRow[],
  ): Promise<{ idMap: Map<string, string>; insertedCount: number; deduplicatedCount: number }>;

  persistIntelligenceAndTruthScore(params: PersistIntelligenceAndTruthScoreParams): Promise<void>;

  recordLiveUsage(params: RecordLiveUsageParams): Promise<void>;

  getAdminBrowserVisibility?(
    userId: string,
    analysisJobId?: string,
  ): Promise<{ isAdmin: boolean; showVisibleWindow: boolean }>;
}

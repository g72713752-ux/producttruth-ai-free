export const JOB_STATUSES = [
  'QUEUED',
  'VALIDATING',
  'SCRAPING',
  'INGESTING',
  'NORMALIZING',
  'DEDUPLICATING',
  'ANALYZING',
  'SCORING',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
]);

export const SUPPORTED_MARKETPLACES = ['amazon', 'flipkart'] as const;
export type Marketplace = (typeof SUPPORTED_MARKETPLACES)[number];

export const ANALYSIS_MODES = ['standard', 'sample', 'byok'] as const;
export type AnalysisMode = (typeof ANALYSIS_MODES)[number];

export const REVIEW_QUALITY_CLASSIFICATIONS = [
  'QUALIFIED',
  'LOW_INFORMATION',
  'DUPLICATE',
  'INVALID',
  'SUSPICIOUS_PATTERN',
  'UNCERTAIN',
] as const;

export type ReviewQualityClassification = (typeof REVIEW_QUALITY_CLASSIFICATIONS)[number];

export const SENTIMENT_LABELS = ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED', 'UNCERTAIN'] as const;

export type SentimentLabel = (typeof SENTIMENT_LABELS)[number];

export const SUSPICION_LEVELS = [
  'LOW_SUSPICION',
  'MODERATE_SUSPICION',
  'HIGH_SUSPICION',
  'INSUFFICIENT_EVIDENCE',
] as const;

export type SuspicionLevel = (typeof SUSPICION_LEVELS)[number];

export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const QUEUE_NAMES = {
  PRODUCT_SCRAPE: 'product-scrape',
  REVIEW_INGESTION: 'review-ingestion',
  REVIEW_NORMALIZATION: 'review-normalization',
  REVIEW_QUALITY: 'review-quality',
  REVIEW_ANALYSIS: 'review-analysis',
  PRODUCT_SCORING: 'product-scoring',
  REPORT_GENERATION: 'report-generation',
  DATA_EXPORT: 'data-export',
  SCRAPING_MEMORY_UPDATE: 'scraping-memory-update',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface ResolvedMarketplaceProduct {
  marketplace: Marketplace;
  countryCode: string;
  currency: string;
  externalProductId: string;
  canonicalUrl: string;
  originalUrl: string;
  variantHints: Record<string, string>;
}

export interface ApiErrorResponse {
  statusCode: number;
  errorCode: string;
  message: string;
  requestId?: string;
  details?: unknown;
  timestamp: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

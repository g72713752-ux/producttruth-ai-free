import type {
  AnalysisJobRow,
  ApiCredentialRow,
  AssistantConversationRow,
  AssistantMessageRow,
  AuditLogRow,
  BrowserEventRow,
  BrowserRunRow,
  BrowserSessionRow,
  DataLabUsageRow,
  DatasetRow,
  ProductAspectSummaryRow,
  ProductComparisonRow,
  ProductInsightRow,
  ProductListingRow,
  ProductRow,
  ProfileRow,
  RawDatasetFileRow,
  ReviewAnalysisRow,
  ReviewAspectRow,
  ReviewExtractionAttemptRow,
  ReviewQualityCheckRow,
  ReviewRow,
  SavedProductRow,
  ScoreSnapshotRow,
  ScrapingJobRow,
  ScrapingPageCheckpointRow,
  ScrapingRunRow,
  TruthScoreRow,
  UsageLedgerRow,
  UserRoleRow,
  WebhookEventRow,
} from '@producttruth/database-types';

export interface AuthUserContext {
  userId: string;
  email: string;
  role: 'user' | 'admin';
  accessToken?: string;
}

export interface LocalDatabaseState {
  localCredentials?: Array<{
    userId: string;
    email: string;
    passwordSalt: string;
    passwordHash: string;
  }>;
  profiles: ProfileRow[];
  userRoles: UserRoleRow[];
  products: ProductRow[];
  productListings: ProductListingRow[];
  analysisJobs: AnalysisJobRow[];
  scrapingJobs: ScrapingJobRow[];
  scrapingRuns: ScrapingRunRow[];
  browserSessions: BrowserSessionRow[];
  browserRuns: BrowserRunRow[];
  browserEvents: BrowserEventRow[];
  scrapingPageCheckpoints: ScrapingPageCheckpointRow[];
  reviewExtractionAttempts: ReviewExtractionAttemptRow[];
  webhookEvents: WebhookEventRow[];
  rawDatasetFiles: RawDatasetFileRow[];
  reviews: ReviewRow[];
  reviewQualityChecks: ReviewQualityCheckRow[];
  reviewAnalyses: ReviewAnalysisRow[];
  reviewAspects: ReviewAspectRow[];
  productAspectSummaries: ProductAspectSummaryRow[];
  productInsights: ProductInsightRow[];
  truthScores: TruthScoreRow[];
  scoreSnapshots: ScoreSnapshotRow[];
  savedProducts: SavedProductRow[];
  productComparisons: ProductComparisonRow[];
  assistantConversations: AssistantConversationRow[];
  assistantMessages: AssistantMessageRow[];
  datasets: DatasetRow[];
  dataLabUsage: DataLabUsageRow[];
  usageLedger: UsageLedgerRow[];
  apiCredentials: ApiCredentialRow[];
  auditLogs: AuditLogRow[];
  systemSettings: Record<string, unknown>;
  providerConfigs: Array<{
    providerType: 'scraping' | 'ai';
    providerName: string;
    enabled: boolean;
    configJson: Record<string, unknown>;
  }>;
  exports: Record<
    string,
    {
      id: string;
      userId: string;
      filename: string;
      mimeType: string;
      content: string;
      expiresAt: string;
      createdAt: string;
    }
  >;
}

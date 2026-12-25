import type {
  AnalysisJobRow,
  AssistantConversationRow,
  AssistantMessageRow,
  AuditLogRow,
  BrowserRunRow,
  BrowserSessionRow,
  DataLabUsageRow,
  DatasetRow,
  Json,
  ProductAspectSummaryRow,
  ProductComparisonRow,
  ProductInsightRow,
  ProductListingRow,
  ProductRow,
  ProfileRow,
  ScrapingJobRow,
  ScrapingPageCheckpointRow,
  ScrapingRunRow,
  ScoreSnapshotRow,
  TruthScoreRow,
  UsageLedgerRow,
} from '@producttruth/database-types';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { EvidenceReviewRecord } from '../../evidence/evidence.types';

export interface ProductListItem {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  description: string | null;
  image_url: string | null;
  created_at: string;
  updated_at: string;
  listings: ProductListingRow[];
  latestScore: TruthScoreRow | null;
  isSaved: boolean;
}

export interface EnrichedReviewItem {
  source: {
    id: string;
    sourceReviewId: string | null;
    rating: number | null;
    ratingScale: number | null;
    title: string | null;
    text: string | null;
    reviewDate: string | null;
    verifiedPurchase: boolean | null;
    helpfulVotes: number | null;
    variant: string | null;
    sourceUrl: string | null;
    isSample: boolean;
  };
  classification: {
    qualityClassification: string;
    qualityScore: number | null;
    qualityReasons: string[];
    sentimentLabel: string;
    sentimentConfidence: number | null;
    providerId: string | null;
    model: string | null;
    aspects: Array<{
      aspect: string;
      sentiment: string;
      evidenceSnippet: string;
      confidence: number;
    }>;
  };
}

export interface ProductReviewsQuery {
  search?: string;
  rating?: string;
  sentiment?: string;
  aspect?: string;
  quality?: string;
  verifiedOnly?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface ProductReviewsPage {
  items: EnrichedReviewItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface StoredExportArtifact {
  id: string;
  userId: string;
  filename: string;
  mimeType: string;
  content: string;
  expiresAt: string;
  createdAt: string;
}

export interface ProviderConfigEntry {
  providerType: 'scraping' | 'ai';
  providerName: string;
  enabled: boolean;
  configJson: Record<string, unknown>;
}

export interface QuotaPolicySettings {
  /** Legacy response field; review-count caps are not enforced. */
  reviewsPerProduct?: number;
  productsPerDay: number;
  concurrentJobs: number;
  /** Legacy response field; review-count caps are not enforced. */
  dailyReviews?: number;
}

export interface IProductsRepository {
  listProducts(userId: string): Promise<ProductListItem[]>;
  listSavedProducts(userId: string): Promise<
    Array<{
      id: string;
      user_id: string;
      product_id: string;
      notes: string | null;
      created_at: string;
      product: ProductRow | null;
      latestScore: TruthScoreRow | null;
    }>
  >;
  saveProduct(
    userId: string,
    productId: string,
  ): Promise<{
    id: string;
    user_id: string;
    product_id: string;
    notes: string | null;
    created_at: string;
  } | null>;
  unsaveProduct(userId: string, productId: string): Promise<void>;
  getProductWithListings(
    productId: string,
  ): Promise<{ product: ProductRow; listings: ProductListingRow[] } | null>;
  getProductReport(productId: string): Promise<{
    product: ProductRow;
    listings: ProductListingRow[];
    isSampleData: boolean;
    truthScore: TruthScoreRow | null;
    reviewVolume: {
      totalStored: number;
      collected: number;
      qualified: number;
      rejected: number;
    };
    sentimentOverview: Record<'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED' | 'UNCERTAIN', number>;
    qualityOverview: Record<
      'QUALIFIED' | 'DUPLICATE' | 'SUSPICIOUS_PATTERN' | 'LOW_INFORMATION' | 'UNCERTAIN',
      number
    >;
    aspectSummaries: ProductAspectSummaryRow[];
    insights: ProductInsightRow[];
    timeline: Array<{ month: string; count: number; averageRating: number | null }>;
  } | null>;
  getProductReviews(
    productId: string,
    query: ProductReviewsQuery,
  ): Promise<ProductReviewsPage | null>;
  getProductAspects(productId: string): Promise<ProductAspectSummaryRow[]>;
  getScoreHistory(productId: string): Promise<ScoreSnapshotRow[]>;
}

export interface IComparisonRepository {
  loadProductsForComparison(productIds: string[]): Promise<
    | {
        missingProductId: string;
      }
    | {
        missingProductId: null;
        entries: Array<{
          product: ProductRow;
          listings: ProductListingRow[];
          truthScore: TruthScoreRow | null;
          aspects: ProductAspectSummaryRow[];
          weaknesses: ProductInsightRow[];
          strengths: ProductInsightRow[];
        }>;
      }
  >;
  createComparison(
    row: Omit<ProductComparisonRow, 'id' | 'created_at'>,
  ): Promise<ProductComparisonRow>;
  listComparisonsForUser(userId: string): Promise<ProductComparisonRow[]>;
  getComparisonById(id: string): Promise<ProductComparisonRow | null>;
  deleteComparison(id: string): Promise<void>;
}

export interface IAssistantRepository {
  createConversation(params: {
    userId: string;
    productIds: string[];
    title: string;
  }): Promise<AssistantConversationRow>;
  listConversationsForUser(userId: string): Promise<AssistantConversationRow[]>;
  getConversationById(id: string): Promise<AssistantConversationRow | null>;
  listMessages(conversationId: string): Promise<AssistantMessageRow[]>;
  getGroundingContext(productIds: string[]): Promise<{
    aspectStats: ProductAspectSummaryRow[];
    truthScores: TruthScoreRow[];
  }>;
  searchReviews(
    productIds: string[],
    keywords: string[],
    sourceId: Marketplace,
  ): Promise<EvidenceReviewRecord[]>;
  countReviewsForSource(productIds: string[], sourceId: Marketplace): Promise<number>;
  saveExchangeAndUsage(params: {
    conversationId: string;
    userId: string;
    question: string;
    answer: string;
    citations: Json;
    insufficientEvidence: boolean;
    modelMetadata: Json;
    providerId: string;
    totalTokens: number;
    estimatedCostUsd: number;
    model: string;
    promptVersion: string;
    durationMs: number;
  }): Promise<AssistantMessageRow>;
}

export interface IDataLabRepository {
  listAccessibleDatasets(userId: string): Promise<DatasetRow[]>;
  getDatasetById(id: string): Promise<DatasetRow | null>;
  listReviewsForDataset(dataset: DatasetRow): Promise<Record<string, unknown>[]>;
  createScrapeAnalysisJob(params: {
    userId: string;
    marketplace: 'amazon' | 'flipkart';
    countryCode: string;
    externalProductId: string;
    canonicalUrl: string;
    currency: string | null;
    mode: 'sample' | 'standard';
    reviewLimit: number;
  }): Promise<{ jobId: string; productId: string }>;
  getAnalysisJobById(jobId: string): Promise<AnalysisJobRow | null>;
  listUserHistory(userId: string): Promise<{ jobs: AnalysisJobRow[]; ledger: UsageLedgerRow[] }>;
  saveExportArtifact(artifact: StoredExportArtifact): Promise<void>;
  getExportArtifact(id: string): Promise<StoredExportArtifact | null>;
}

export interface IAdminRepository {
  getOverviewMetrics(): Promise<{
    totalUsers: number;
    totalJobs: number;
    completedJobs: number;
    failedJobs: number;
    partialJobs: number;
    marketplaceDistribution: { amazon: number; flipkart: number };
    reviewsCollected: number;
    reviewsQualified: number;
    duplicateRate: number;
    suspiciousRate: number;
    spendTodayUsd: number;
    killSwitch: { enabled: boolean; reason: string | null };
  }>;
  listAllJobs(): Promise<AnalysisJobRow[]>;
  retryJob(adminUserId: string, jobId: string): Promise<boolean>;
  cancelJob(adminUserId: string, jobId: string): Promise<boolean>;
  getScrapingMetadata(): Promise<{
    scrapingJobs: ScrapingJobRow[];
    scrapingRuns: ScrapingRunRow[];
    browserSessions: Array<{
      id: string;
      scrapingJobId: string;
      browserProvider: BrowserSessionRow['browser_provider'];
      state: BrowserSessionRow['state'];
      startedAt: string;
      lastActiveAt: string;
      closedAt: string | null;
      failureReason: string | null;
    }>;
    browserRuns: BrowserRunRow[];
    scrapingPageCheckpoints: ScrapingPageCheckpointRow[];
  }>;
  getProvidersAndSettings(): Promise<{
    providers: ProviderConfigEntry[];
    systemSettings: Record<string, unknown>;
  }>;
  getUsageAndDailyQuota(): Promise<{
    usageLedger: UsageLedgerRow[];
    dailyUsage: DataLabUsageRow[];
  }>;
  listUsers(): Promise<
    Array<{
      id: string;
      email: string;
      fullName: string | null;
      roles: Array<'user' | 'admin'>;
      createdAt: string;
    }>
  >;
  listAuditLogs(): Promise<AuditLogRow[]>;
  updateQuotas(adminUserId: string, quotas: QuotaPolicySettings): Promise<void>;
  updateSettings(
    adminUserId: string,
    patch: {
      dailyGlobalBudgetUsd?: number;
      adminVisibleBrowserWindow?: boolean;
      providerUpdates?: Array<{
        providerType: 'scraping' | 'ai';
        providerName: string;
        enabled: boolean;
      }>;
    },
  ): Promise<void>;
  setKillSwitch(
    adminUserId: string,
    setting: { enabled: boolean; reason: string | null },
  ): Promise<void>;
}

export interface IUsersRepository {
  updateProfile(
    userId: string,
    patch: { fullName?: string; defaultMarketplace?: 'amazon' | 'flipkart' },
  ): Promise<ProfileRow | null>;
  deleteAccount(userId: string): Promise<void>;
}

export interface IBudgetQuotaRepository {
  getQuotaInputs(
    userId: string,
    today: string,
  ): Promise<{
    policy: QuotaPolicySettings | null;
    usageRow: DataLabUsageRow | null;
    activeConcurrentJobs: number;
    killSwitch: { enabled: boolean; reason: string | null } | null;
    budgetLimit: number | null;
    globalSpendTodayUsd: number;
  }>;
  hasByokCredential(userId: string): Promise<boolean>;
  recordLiveUsage(params: {
    userId: string;
    analysisJobId: string;
    provider: string;
    reviewsCount: number;
    estimatedCostUsd: number;
    actualCostUsd?: number | null;
  }): Promise<void>;
}

export interface DomainRepositories {
  products: IProductsRepository;
  comparison: IComparisonRepository;
  assistant: IAssistantRepository;
  dataLab: IDataLabRepository;
  admin: IAdminRepository;
  users: IUsersRepository;
  budgetQuota: IBudgetQuotaRepository;
}

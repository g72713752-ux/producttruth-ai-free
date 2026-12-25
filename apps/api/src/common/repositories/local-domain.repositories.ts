import type {
  AnalysisJobRow,
  Json,
  ProductComparisonRow,
  ProductRow,
  RawDatasetFileRow,
  ReviewQualityCheckRow,
  ReviewRow,
} from '@producttruth/database-types';
import type {
  IPipelineExecutionBackend,
  PersistIntelligenceAndTruthScoreParams,
  PersistScrapingTelemetryParams,
  RecordLiveUsageParams,
} from '@producttruth/worker/pipeline';
import type { DataStoreService } from '../data-store.service';
import type { EvidenceQualityClassification } from '../../evidence/evidence.types';
import type {
  DomainRepositories,
  IAdminRepository,
  IAssistantRepository,
  IBudgetQuotaRepository,
  IComparisonRepository,
  IDataLabRepository,
  IProductsRepository,
  IUsersRepository,
  ProviderConfigEntry,
  QuotaPolicySettings,
  StoredExportArtifact,
} from './domain-repositories.interfaces';
import {
  buildEnrichedReviewItems,
  buildReviewTimeline,
  filterAndPaginateEnrichedReviews,
} from './product-utils';

const ACTIVE_QUOTA_STATUSES = new Set([
  'QUEUED',
  'VALIDATING',
  'SCRAPING',
  'INGESTING',
  'NORMALIZING',
  'DEDUPLICATING',
  'ANALYZING',
  'SCORING',
]);

export class LocalPipelineExecutionBackend implements IPipelineExecutionBackend {
  readonly mode = 'local-memory' as const;

  constructor(private readonly store: DataStoreService) {}

  newId(): string {
    return this.store.newId();
  }

  async getAnalysisJob(jobId: string): Promise<AnalysisJobRow | null> {
    return this.store.readLocalState().analysisJobs.find((j) => j.id === jobId) ?? null;
  }

  async updateAnalysisJob(jobId: string, patch: Partial<AnalysisJobRow>): Promise<void> {
    this.store.mutateLocalState((state) => {
      const target = state.analysisJobs.find((j) => j.id === jobId);
      if (target) {
        Object.assign(target, patch);
      }
    });
  }

  async getProductListing(listingId: string) {
    return this.store.readLocalState().productListings.find((l) => l.id === listingId) ?? null;
  }

  async getProduct(productId: string) {
    return this.store.readLocalState().products.find((p) => p.id === productId) ?? null;
  }

  async getAdminBrowserVisibility(
    userId: string,
    analysisJobId?: string,
  ): Promise<{ isAdmin: boolean; showVisibleWindow: boolean }> {
    const state = this.store.readLocalState();
    const isAdmin = state.userRoles.some((r) => r.user_id === userId && r.role === 'admin');
    if (!isAdmin) {
      return { isAdmin: false, showVisibleWindow: false };
    }
    const jobOverride = analysisJobId
      ? (state.systemSettings[`browser.job_override:${analysisJobId}`] as
          { enabled?: boolean } | undefined)
      : undefined;
    if (jobOverride && typeof jobOverride.enabled === 'boolean') {
      return { isAdmin: true, showVisibleWindow: jobOverride.enabled };
    }
    const globalSetting = state.systemSettings['browser.admin_visible_window'] as
      { enabled?: boolean } | undefined;
    return {
      isAdmin: true,
      showVisibleWindow: globalSetting?.enabled ?? true,
    };
  }

  async updateProductMetadata(
    productId: string,
    patch: Partial<Pick<ProductRow, 'name' | 'brand' | 'category' | 'updated_at'>>,
  ): Promise<void> {
    this.store.mutateLocalState((state) => {
      const prod = state.products.find((p) => p.id === productId);
      if (prod) Object.assign(prod, patch);
    });
  }

  async persistScrapingTelemetry(params: PersistScrapingTelemetryParams): Promise<void> {
    this.store.mutateLocalState((state) => {
      state.scrapingJobs.push(params.scrapingJob);
      state.scrapingRuns.push(params.scrapingRun);
      if (params.browserSession) state.browserSessions.push(params.browserSession);
      if (params.browserRun) state.browserRuns.push(params.browserRun);
      if (params.checkpoints) {
        for (const cp of params.checkpoints) state.scrapingPageCheckpoints.push(cp);
      }
    });
  }

  async insertRawDatasetFile(row: RawDatasetFileRow): Promise<void> {
    this.store.mutateLocalState((state) => {
      state.rawDatasetFiles.push(row);
    });
  }

  async upsertReviewsIdempotently(
    listingId: string,
    rows: ReviewRow[],
  ): Promise<{ idMap: Map<string, string>; insertedCount: number; deduplicatedCount: number }> {
    const idMap = new Map<string, string>();
    let insertedCount = 0;
    let deduplicatedCount = 0;

    this.store.mutateLocalState((state) => {
      for (const candidate of rows) {
        const existing = state.reviews.find(
          (r) =>
            r.product_listing_id === listingId &&
            ((candidate.source_review_id && r.source_review_id === candidate.source_review_id) ||
              r.content_hash === candidate.content_hash),
        );
        if (existing) {
          idMap.set(candidate.id, existing.id);
          deduplicatedCount++;
        } else {
          state.reviews.push(candidate);
          idMap.set(candidate.id, candidate.id);
          insertedCount++;
        }
      }
    });

    return { idMap, insertedCount, deduplicatedCount };
  }

  async persistIntelligenceAndTruthScore(
    params: PersistIntelligenceAndTruthScoreParams,
  ): Promise<void> {
    this.store.mutateLocalState((state) => {
      state.reviewQualityChecks = state.reviewQualityChecks.filter(
        (q) => q.analysis_job_id !== params.analysisJobId,
      );
      const oldAnalysisIds = new Set(
        state.reviewAnalyses
          .filter((a) => a.analysis_job_id === params.analysisJobId)
          .map((a) => a.id),
      );
      state.reviewAspects = state.reviewAspects.filter(
        (ra) => !oldAnalysisIds.has(ra.review_analysis_id),
      );
      state.reviewAnalyses = state.reviewAnalyses.filter(
        (a) => a.analysis_job_id !== params.analysisJobId,
      );
      state.productAspectSummaries = state.productAspectSummaries.filter(
        (p) => p.analysis_job_id !== params.analysisJobId,
      );
      state.productInsights = state.productInsights.filter(
        (i) => i.analysis_job_id !== params.analysisJobId,
      );
      state.truthScores = state.truthScores.filter(
        (t) => t.analysis_job_id !== params.analysisJobId,
      );
      state.usageLedger = state.usageLedger.filter(
        (u) => !(u.analysis_job_id === params.analysisJobId && u.resource_type === 'ai_inference'),
      );

      state.reviewQualityChecks.push(...params.qualityChecks);
      state.reviewAnalyses.push(...params.reviewAnalyses);
      state.reviewAspects.push(...params.reviewAspects);
      state.productAspectSummaries.push(...params.aspectSummaries);
      state.productInsights.push(...params.insights);
      state.truthScores.push(params.truthScore);
      state.scoreSnapshots.push(params.scoreSnapshot);
      state.usageLedger.push(...params.usageEntries);
    });
  }

  async recordLiveUsage(params: RecordLiveUsageParams): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    const now = new Date().toISOString();

    this.store.mutateLocalState((state) => {
      const exists = state.usageLedger.some(
        (u) => u.analysis_job_id === params.analysisJobId && u.resource_type === 'scraping_reviews',
      );
      if (exists) return;

      let usage = state.dataLabUsage.find(
        (u) => u.user_id === params.userId && u.usage_date === today,
      );
      if (!usage) {
        usage = {
          id: this.store.newId(),
          user_id: params.userId,
          usage_date: today,
          products_scraped_today: 0,
          reviews_scraped_today: 0,
          active_concurrent_jobs: 0,
          updated_at: now,
        };
        state.dataLabUsage.push(usage);
      }

      usage.products_scraped_today += 1;
      usage.reviews_scraped_today += params.reviewsCount;
      usage.updated_at = now;

      state.usageLedger.push({
        id: this.store.newId(),
        user_id: params.userId,
        analysis_job_id: params.analysisJobId,
        scraping_run_id: null,
        provider: params.provider,
        resource_type: 'scraping_reviews',
        units: params.reviewsCount,
        estimated_cost_usd: params.estimatedCostUsd,
        actual_cost_usd: params.actualCostUsd ?? null,
        currency: 'USD',
        metadata: {},
        created_at: now,
      });
    });
  }
}

export function createLocalDomainRepositories(store: DataStoreService): DomainRepositories {
  const products: IProductsRepository = {
    async listProducts(userId) {
      const state = store.readLocalState();
      return state.products.map((product) => {
        const listings = state.productListings.filter((l) => l.product_id === product.id);
        const latestScore = state.truthScores
          .filter((t) => t.product_id === product.id)
          .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];
        const isSaved = state.savedProducts.some(
          (s) => s.user_id === userId && s.product_id === product.id,
        );
        return {
          ...product,
          listings,
          latestScore: latestScore ?? null,
          isSaved,
        };
      });
    },

    async listSavedProducts(userId) {
      const state = store.readLocalState();
      return state.savedProducts
        .filter((s) => s.user_id === userId)
        .map((s) => {
          const product = state.products.find((p) => p.id === s.product_id);
          const latestScore = state.truthScores
            .filter((t) => t.product_id === s.product_id)
            .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];
          return {
            ...s,
            product: product ?? null,
            latestScore: latestScore ?? null,
          };
        });
    },

    async saveProduct(userId, productId) {
      const state = store.readLocalState();
      const product = state.products.find((p) => p.id === productId);
      if (!product) return null;

      const existing = state.savedProducts.find(
        (s) => s.user_id === userId && s.product_id === productId,
      );
      if (existing) return existing;

      return store.mutateLocalState((s) => {
        const row = {
          id: store.newId(),
          user_id: userId,
          product_id: productId,
          notes: null,
          created_at: new Date().toISOString(),
        };
        s.savedProducts.push(row);
        return row;
      });
    },

    async unsaveProduct(userId, productId) {
      store.mutateLocalState((s) => {
        s.savedProducts = s.savedProducts.filter(
          (row) => !(row.user_id === userId && row.product_id === productId),
        );
      });
    },

    async getProductWithListings(productId) {
      const state = store.readLocalState();
      const product = state.products.find((p) => p.id === productId);
      if (!product) return null;
      const listings = state.productListings.filter((l) => l.product_id === product.id);
      return { product, listings };
    },

    async getProductReport(productId) {
      const state = store.readLocalState();
      const product = state.products.find((p) => p.id === productId);
      if (!product) return null;

      const listings = state.productListings.filter((l) => l.product_id === productId);
      const listingIds = new Set(listings.map((l) => l.id));
      const truthScore =
        state.truthScores
          .filter((t) => t.product_id === productId)
          .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0] ?? null;

      const jobId = truthScore?.analysis_job_id;
      const aspectSummaries = jobId
        ? state.productAspectSummaries.filter(
            (a) => a.product_id === productId && a.analysis_job_id === jobId,
          )
        : [];
      const insights = jobId
        ? state.productInsights.filter(
            (i) => i.product_id === productId && i.analysis_job_id === jobId,
          )
        : [];

      const productReviews = state.reviews.filter((r) => listingIds.has(r.product_listing_id));
      const reviewIds = new Set(productReviews.map((r) => r.id));

      const qualityChecks = state.reviewQualityChecks.filter(
        (q) => reviewIds.has(q.review_id) && (!jobId || q.analysis_job_id === jobId),
      );
      const analyses = state.reviewAnalyses.filter(
        (a) => reviewIds.has(a.review_id) && (!jobId || a.analysis_job_id === jobId),
      );

      const sentimentOverview = {
        POSITIVE: analyses.filter((a) => a.sentiment_label === 'POSITIVE').length,
        NEGATIVE: analyses.filter((a) => a.sentiment_label === 'NEGATIVE').length,
        NEUTRAL: analyses.filter((a) => a.sentiment_label === 'NEUTRAL').length,
        MIXED: analyses.filter((a) => a.sentiment_label === 'MIXED').length,
        UNCERTAIN: analyses.filter((a) => a.sentiment_label === 'UNCERTAIN').length,
      };
      const qualityOverview = {
        QUALIFIED: qualityChecks.filter((q) => q.classification === 'QUALIFIED').length,
        DUPLICATE: qualityChecks.filter((q) => q.classification === 'DUPLICATE').length,
        SUSPICIOUS_PATTERN: qualityChecks.filter((q) => q.classification === 'SUSPICIOUS_PATTERN')
          .length,
        LOW_INFORMATION: qualityChecks.filter((q) => q.classification === 'LOW_INFORMATION').length,
        UNCERTAIN: qualityChecks.filter((q) => q.classification === 'UNCERTAIN').length,
      };
      const job = jobId ? state.analysisJobs.find((j) => j.id === jobId) : undefined;

      return {
        product,
        listings,
        isSampleData: productReviews.some((r) => r.is_sample),
        truthScore,
        reviewVolume: {
          totalStored: productReviews.length,
          collected: job?.collected_review_count ?? productReviews.length,
          qualified: truthScore?.qualified_review_count ?? qualityOverview.QUALIFIED,
          rejected: job?.rejected_review_count ?? 0,
        },
        sentimentOverview,
        qualityOverview,
        aspectSummaries,
        insights,
        timeline: buildReviewTimeline(productReviews),
      };
    },

    async getProductReviews(productId, query) {
      const state = store.readLocalState();
      const listingIds = new Set(
        state.productListings.filter((l) => l.product_id === productId).map((l) => l.id),
      );
      if (listingIds.size === 0) return null;

      const reviews = state.reviews.filter((r) => listingIds.has(r.product_listing_id));
      const enriched = buildEnrichedReviewItems({
        reviews,
        qualityChecks: state.reviewQualityChecks,
        analyses: state.reviewAnalyses,
        aspects: state.reviewAspects,
      });

      return filterAndPaginateEnrichedReviews(enriched, query);
    },

    async getProductAspects(productId) {
      const state = store.readLocalState();
      const latestScore = state.truthScores
        .filter((t) => t.product_id === productId)
        .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];

      return latestScore
        ? state.productAspectSummaries.filter(
            (a) => a.product_id === productId && a.analysis_job_id === latestScore.analysis_job_id,
          )
        : [];
    },

    async getScoreHistory(productId) {
      return store
        .readLocalState()
        .scoreSnapshots.filter((s) => s.product_id === productId)
        .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
    },
  };

  const comparison: IComparisonRepository = {
    async loadProductsForComparison(productIds) {
      const state = store.readLocalState();
      const entries = [];
      for (const pid of productIds) {
        const product = state.products.find((p) => p.id === pid);
        if (!product) return { missingProductId: pid };

        const listings = state.productListings.filter((l) => l.product_id === pid);
        const truthScore =
          state.truthScores
            .filter((t) => t.product_id === pid)
            .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0] ?? null;
        const aspects = truthScore
          ? state.productAspectSummaries.filter(
              (a) => a.product_id === pid && a.analysis_job_id === truthScore.analysis_job_id,
            )
          : [];
        const jobInsights = truthScore
          ? state.productInsights.filter(
              (i) => i.product_id === pid && i.analysis_job_id === truthScore.analysis_job_id,
            )
          : [];
        const weaknesses = jobInsights.filter((i) => i.insight_type === 'WEAKNESS');
        const strengths = jobInsights.filter((i) => i.insight_type === 'STRENGTH');
        entries.push({ product, listings, truthScore, aspects, weaknesses, strengths });
      }
      return { missingProductId: null, entries };
    },

    async createComparison(row) {
      return store.mutateLocalState((s) => {
        const created: ProductComparisonRow = {
          id: store.newId(),
          ...row,
          created_at: new Date().toISOString(),
        };
        s.productComparisons.push(created);
        return created;
      });
    },

    async listComparisonsForUser(userId) {
      return store
        .readLocalState()
        .productComparisons.filter((c) => c.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async getComparisonById(id) {
      return store.readLocalState().productComparisons.find((c) => c.id === id) ?? null;
    },

    async deleteComparison(id) {
      store.mutateLocalState((s) => {
        s.productComparisons = s.productComparisons.filter((c) => c.id !== id);
      });
    },
  };

  const assistant: IAssistantRepository = {
    async createConversation(params) {
      const now = new Date().toISOString();
      return store.mutateLocalState((state) => {
        const created = {
          id: store.newId(),
          user_id: params.userId,
          product_ids: params.productIds,
          title: params.title,
          created_at: now,
          updated_at: now,
        };
        state.assistantConversations.push(created);
        return created;
      });
    },

    async listConversationsForUser(userId) {
      return store
        .readLocalState()
        .assistantConversations.filter((c) => c.user_id === userId)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },

    async getConversationById(id) {
      return store.readLocalState().assistantConversations.find((c) => c.id === id) ?? null;
    },

    async listMessages(conversationId) {
      return store
        .readLocalState()
        .assistantMessages.filter((m) => m.conversation_id === conversationId)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
    },

    async getGroundingContext(productIds) {
      const state = store.readLocalState();
      const truthScoreByProduct = new Map<string, (typeof state.truthScores)[number]>();
      for (const score of state.truthScores) {
        if (!productIds.includes(score.product_id)) continue;
        const latest = truthScoreByProduct.get(score.product_id);
        if (!latest || score.calculated_at > latest.calculated_at) {
          truthScoreByProduct.set(score.product_id, score);
        }
      }
      const truthScores = Array.from(truthScoreByProduct.values());
      const latestJobIds = new Set(truthScores.map((score) => score.analysis_job_id));
      const aspectStats = state.productAspectSummaries.filter(
        (aspect) =>
          latestJobIds.has(aspect.analysis_job_id) && productIds.includes(aspect.product_id),
      );
      return { aspectStats, truthScores };
    },

    async searchReviews(productIds, keywords, sourceId) {
      const safeKeywords = keywords
        .map((keyword) => keyword.trim().toLowerCase())
        .filter((keyword) => keyword === '' || /^[\p{L}\p{N}]+$/u.test(keyword));
      if (productIds.length === 0 || safeKeywords.length === 0) return [];
      const state = store.readLocalState();
      const listingById = new Map(
        state.productListings
          .filter(
            (listing) =>
              productIds.includes(listing.product_id) && listing.marketplace === sourceId,
          )
          .map((listing) => [listing.id, listing]),
      );
      const productsById = new Map(
        state.products
          .filter((product) => productIds.includes(product.id))
          .map((product) => [product.id, product]),
      );
      const latestScoreByProduct = new Map<string, (typeof state.truthScores)[number]>();
      for (const score of state.truthScores) {
        if (!productIds.includes(score.product_id)) continue;
        const latest = latestScoreByProduct.get(score.product_id);
        if (!latest || score.calculated_at > latest.calculated_at) {
          latestScoreByProduct.set(score.product_id, score);
        }
      }
      const latestJobIds = new Set(
        Array.from(latestScoreByProduct.values()).map((score) => score.analysis_job_id),
      );
      const qualityByReviewId = new Map<string, ReviewQualityCheckRow>();
      for (const check of state.reviewQualityChecks) {
        if (latestJobIds.has(check.analysis_job_id) && !qualityByReviewId.has(check.review_id)) {
          qualityByReviewId.set(check.review_id, check);
        }
      }

      return state.reviews
        .flatMap((review) => {
          const listing = listingById.get(review.product_listing_id);
          const product = listing ? productsById.get(listing.product_id) : undefined;
          if (!listing || !product) return [];
          const text = `${review.title ?? ''} ${review.review_text ?? ''}`.trim();
          const lower = text.toLowerCase();
          const overlap = safeKeywords.includes('')
            ? 1
            : safeKeywords.filter((keyword) => lower.includes(keyword)).length;
          if (overlap === 0) return [];
          const quality = qualityByReviewId.get(review.id);
          return [
            {
              reviewId: review.id,
              sourceId,
              productId: product.id,
              productName: product.name,
              rating: review.rating,
              reviewDate: review.review_date,
              snippet: text.slice(0, 1200),
              overlap,
              isSample: review.is_sample,
              verifiedPurchase: review.verified_purchase,
              sourceUrl: review.source_url,
              originalId: review.source_review_id,
              collectedAt: review.scraped_at,
              qualityClassification:
                (quality?.classification as EvidenceQualityClassification | undefined) ?? null,
              qualityScore:
                quality?.quality_score !== undefined ? Number(quality.quality_score) : null,
            },
          ];
        })
        .sort((a, b) => b.overlap - a.overlap)
        .slice(0, 500);
    },

    async countReviewsForSource(productIds, sourceId) {
      if (productIds.length === 0) return 0;
      const state = store.readLocalState();
      const listingIds = new Set(
        state.productListings
          .filter(
            (listing) =>
              productIds.includes(listing.product_id) && listing.marketplace === sourceId,
          )
          .map((listing) => listing.id),
      );
      return state.reviews.filter((review) => listingIds.has(review.product_listing_id)).length;
    },

    async saveExchangeAndUsage(params) {
      const userMsgTime = new Date().toISOString();
      const assistantMsgTime = new Date(Date.now() + 1).toISOString();
      return store.mutateLocalState((s) => {
        s.assistantMessages.push({
          id: store.newId(),
          conversation_id: params.conversationId,
          role: 'user',
          content: params.question,
          citations: [],
          insufficient_evidence: false,
          model_metadata: null,
          created_at: userMsgTime,
        });
        const assistantMsg = {
          id: store.newId(),
          conversation_id: params.conversationId,
          role: 'assistant' as const,
          content: params.answer,
          citations: params.citations,
          insufficient_evidence: params.insufficientEvidence,
          model_metadata: params.modelMetadata,
          created_at: assistantMsgTime,
        };
        s.assistantMessages.push(assistantMsg);
        const targetConv = s.assistantConversations.find((c) => c.id === params.conversationId);
        if (targetConv) targetConv.updated_at = assistantMsgTime;
        s.usageLedger.push({
          id: store.newId(),
          user_id: params.userId,
          analysis_job_id: null,
          scraping_run_id: null,
          provider: params.providerId,
          resource_type: 'ai_assistant',
          units: params.totalTokens,
          estimated_cost_usd: params.estimatedCostUsd,
          actual_cost_usd: params.estimatedCostUsd,
          currency: 'USD',
          metadata: {
            model: params.model,
            promptVersion: params.promptVersion,
            durationMs: params.durationMs,
          },
          created_at: assistantMsgTime,
        });
        return assistantMsg;
      });
    },
  };

  const dataLab: IDataLabRepository = {
    async listAccessibleDatasets(userId) {
      return store.readLocalState().datasets.filter((d) => d.is_sample || d.user_id === userId);
    },

    async getDatasetById(id) {
      return store.readLocalState().datasets.find((d) => d.id === id) ?? null;
    },

    async listReviewsForDataset() {
      return [];
    },

    async createScrapeAnalysisJob(params) {
      const now = new Date().toISOString();
      return store.mutateLocalState((state) => {
        let listing = state.productListings.find(
          (l) =>
            l.marketplace === params.marketplace &&
            l.country_code === params.countryCode &&
            l.external_product_id === params.externalProductId,
        );
        let prodId = listing?.product_id;
        if (!listing) {
          prodId = store.newId();
          state.products.push({
            id: prodId,
            name: `${params.marketplace.toUpperCase()} Data Lab ${params.externalProductId}`,
            brand: null,
            category: 'electronics',
            description: null,
            image_url: null,
            created_at: now,
            updated_at: now,
          });
          listing = {
            id: store.newId(),
            product_id: prodId,
            marketplace: params.marketplace,
            external_product_id: params.externalProductId,
            canonical_url: params.canonicalUrl,
            country_code: params.countryCode,
            currency: params.currency,
            last_scraped_at: null,
            created_at: now,
          };
          state.productListings.push(listing);
        }

        const id = store.newId();
        state.analysisJobs.push({
          id,
          user_id: params.userId,
          product_listing_id: listing.id,
          status: 'QUEUED',
          progress: 0,
          mode: params.mode,
          requested_review_limit: params.reviewLimit,
          collected_review_count: 0,
          qualified_review_count: 0,
          rejected_review_count: 0,
          error_code: null,
          error_message: null,
          idempotency_key: `datalab-${id}`,
          pipeline_version: 'v1.0.0',
          started_at: null,
          completed_at: null,
          created_at: now,
        });

        return { jobId: id, productId: prodId! };
      });
    },

    async getAnalysisJobById(jobId) {
      return store.readLocalState().analysisJobs.find((j) => j.id === jobId) ?? null;
    },

    async listUserHistory(userId) {
      const state = store.readLocalState();
      const jobs = state.analysisJobs
        .filter((j) => j.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const ledger = state.usageLedger
        .filter((l) => l.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { jobs, ledger };
    },

    async saveExportArtifact(artifact: StoredExportArtifact) {
      store.mutateLocalState((s) => {
        s.exports[artifact.id] = artifact;
      });
    },

    async getExportArtifact(id) {
      return store.readLocalState().exports[id] ?? null;
    },
  };

  const admin: IAdminRepository = {
    async getOverviewMetrics() {
      const state = store.readLocalState();
      const today = new Date().toISOString().slice(0, 10);
      const completed = state.analysisJobs.filter((j) => j.status === 'COMPLETED').length;
      const failed = state.analysisJobs.filter((j) => j.status === 'FAILED').length;
      const partial = state.analysisJobs.filter((j) => j.status === 'PARTIAL').length;
      const totalReviews = state.reviews.length;
      const latestCheckByReview = new Map<string, ReviewQualityCheckRow>();
      for (const q of state.reviewQualityChecks) {
        latestCheckByReview.set(q.review_id, q);
      }
      const uniqueChecks = Array.from(latestCheckByReview.values());
      const qualified = uniqueChecks.filter((q) => q.classification === 'QUALIFIED').length;
      const duplicates = uniqueChecks.filter((q) => q.classification === 'DUPLICATE').length;
      const suspicious = uniqueChecks.filter(
        (q) => q.classification === 'SUSPICIOUS_PATTERN',
      ).length;
      const marketplaceDistribution = {
        amazon: state.productListings.filter((l) => l.marketplace === 'amazon').length,
        flipkart: state.productListings.filter((l) => l.marketplace === 'flipkart').length,
      };
      const spendTodayUsd = state.usageLedger
        .filter((l) => l.created_at.startsWith(today))
        .reduce((sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0), 0);

      return {
        totalUsers: state.profiles.length,
        totalJobs: state.analysisJobs.length,
        completedJobs: completed,
        failedJobs: failed,
        partialJobs: partial,
        marketplaceDistribution,
        reviewsCollected: totalReviews,
        reviewsQualified: qualified,
        duplicateRate: totalReviews > 0 ? Math.round((duplicates / totalReviews) * 1000) / 10 : 0,
        suspiciousRate: totalReviews > 0 ? Math.round((suspicious / totalReviews) * 1000) / 10 : 0,
        spendTodayUsd: Math.round(spendTodayUsd * 10000) / 10000,
        killSwitch: (state.systemSettings['scraping.kill_switch'] as {
          enabled: boolean;
          reason: string | null;
        }) ?? { enabled: false, reason: null },
      };
    },

    async listAllJobs() {
      return store
        .readLocalState()
        .analysisJobs.sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async retryJob(adminUserId, jobId) {
      const job = store.readLocalState().analysisJobs.find((j) => j.id === jobId);
      if (!job || job.status !== 'FAILED') return false;
      store.mutateLocalState((s) => {
        const target = s.analysisJobs.find((j) => j.id === jobId);
        if (target) {
          target.status = 'QUEUED';
          target.progress = 0;
          target.error_code = null;
          target.error_message = null;
          target.completed_at = null;
        }
        s.auditLogs.push({
          id: store.newId(),
          actor_user_id: adminUserId,
          action: 'JOB_RETRY',
          target_type: 'analysis_job',
          target_id: jobId,
          details: {},
          ip_address: null,
          created_at: new Date().toISOString(),
        });
      });
      return true;
    },

    async cancelJob(adminUserId, jobId) {
      const job = store.readLocalState().analysisJobs.find((j) => j.id === jobId);
      if (
        !job ||
        job.status === 'COMPLETED' ||
        job.status === 'PARTIAL' ||
        job.status === 'FAILED' ||
        job.status === 'CANCELLED'
      )
        return false;
      store.mutateLocalState((s) => {
        const target = s.analysisJobs.find((j) => j.id === jobId);
        if (target) {
          target.status = 'CANCELLED';
          target.completed_at = new Date().toISOString();
        }
        s.auditLogs.push({
          id: store.newId(),
          actor_user_id: adminUserId,
          action: 'JOB_CANCEL',
          target_type: 'analysis_job',
          target_id: jobId,
          details: {},
          ip_address: null,
          created_at: new Date().toISOString(),
        });
      });
      return true;
    },

    async getScrapingMetadata() {
      const state = store.readLocalState();
      return {
        scrapingJobs: state.scrapingJobs,
        scrapingRuns: state.scrapingRuns,
        browserSessions: state.browserSessions.map((s) => ({
          id: s.id,
          scrapingJobId: s.scraping_job_id,
          browserProvider: s.browser_provider,
          state: s.state,
          startedAt: s.started_at,
          lastActiveAt: s.last_active_at,
          closedAt: s.closed_at,
          failureReason: s.failure_reason,
        })),
        browserRuns: state.browserRuns,
        scrapingPageCheckpoints: state.scrapingPageCheckpoints,
      };
    },

    async getProvidersAndSettings() {
      const state = store.readLocalState();
      return {
        providers: state.providerConfigs as ProviderConfigEntry[],
        systemSettings: state.systemSettings,
      };
    },

    async getUsageAndDailyQuota() {
      const state = store.readLocalState();
      return {
        usageLedger: state.usageLedger,
        dailyUsage: state.dataLabUsage,
      };
    },

    async listUsers() {
      const state = store.readLocalState();
      return state.profiles.map((p) => ({
        id: p.id,
        email: p.email,
        fullName: p.full_name,
        roles: state.userRoles.filter((r) => r.user_id === p.id).map((r) => r.role),
        createdAt: p.created_at,
      }));
    },

    async listAuditLogs() {
      return store
        .readLocalState()
        .auditLogs.sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async updateQuotas(adminUserId, quotas) {
      store.mutateLocalState((s) => {
        const existing = (s.systemSettings['quotas.free_tier'] ?? {}) as Record<string, unknown>;
        s.systemSettings['quotas.free_tier'] = { ...existing, ...quotas };
        s.auditLogs.push({
          id: store.newId(),
          actor_user_id: adminUserId,
          action: 'UPDATE_QUOTAS',
          target_type: 'system_settings',
          target_id: 'quotas.free_tier',
          details: quotas as unknown as Json,
          ip_address: null,
          created_at: new Date().toISOString(),
        });
      });
    },

    async updateSettings(adminUserId, patch) {
      store.mutateLocalState((s) => {
        if (patch.dailyGlobalBudgetUsd !== undefined) {
          s.systemSettings['scraping.daily_global_budget_usd'] = {
            limit: patch.dailyGlobalBudgetUsd,
          };
        }
        if (patch.adminVisibleBrowserWindow !== undefined) {
          s.systemSettings['browser.admin_visible_window'] = {
            enabled: patch.adminVisibleBrowserWindow,
          };
        }
        if (patch.providerUpdates) {
          for (const upd of patch.providerUpdates) {
            const target = s.providerConfigs.find(
              (p) => p.providerType === upd.providerType && p.providerName === upd.providerName,
            );
            if (target) target.enabled = upd.enabled;
          }
        }
        s.auditLogs.push({
          id: store.newId(),
          actor_user_id: adminUserId,
          action: 'UPDATE_SETTINGS',
          target_type: 'system_settings',
          target_id: 'global',
          details: patch,
          ip_address: null,
          created_at: new Date().toISOString(),
        });
      });
    },

    async setKillSwitch(adminUserId, setting) {
      store.mutateLocalState((s) => {
        s.systemSettings['scraping.kill_switch'] = setting;
        s.auditLogs.push({
          id: store.newId(),
          actor_user_id: adminUserId,
          action: setting.enabled ? 'ACTIVATE_KILL_SWITCH' : 'RESUME_SCRAPING',
          target_type: 'system_settings',
          target_id: 'scraping.kill_switch',
          details: setting,
          ip_address: null,
          created_at: new Date().toISOString(),
        });
      });
    },
  };

  const users: IUsersRepository = {
    async updateProfile(userId, patch) {
      const now = new Date().toISOString();
      return store.mutateLocalState((state) => {
        const profile = state.profiles.find((p) => p.id === userId);
        if (!profile) return null;
        if (patch.fullName !== undefined) profile.full_name = patch.fullName;
        if (patch.defaultMarketplace !== undefined) {
          profile.default_marketplace = patch.defaultMarketplace;
        }
        profile.updated_at = now;
        return profile;
      });
    },

    async deleteAccount(userId) {
      store.mutateLocalState((state) => {
        state.profiles = state.profiles.filter((p) => p.id !== userId);
        state.userRoles = state.userRoles.filter((r) => r.user_id !== userId);
        state.savedProducts = state.savedProducts.filter((s) => s.user_id !== userId);
        state.productComparisons = state.productComparisons.filter((c) => c.user_id !== userId);
        state.apiCredentials = state.apiCredentials.filter((k) => k.user_id !== userId);
        const userConvIds = new Set(
          state.assistantConversations.filter((c) => c.user_id === userId).map((c) => c.id),
        );
        state.assistantConversations = state.assistantConversations.filter(
          (c) => c.user_id !== userId,
        );
        state.assistantMessages = state.assistantMessages.filter(
          (m) => !userConvIds.has(m.conversation_id),
        );
        state.analysisJobs = state.analysisJobs.filter((j) => j.user_id !== userId);
      });
    },
  };

  const localBackend = new LocalPipelineExecutionBackend(store);
  const budgetQuota: IBudgetQuotaRepository = {
    async getQuotaInputs(userId, today) {
      const state = store.readLocalState();
      const policy =
        (state.systemSettings['quotas.free_tier'] as QuotaPolicySettings | undefined) ?? null;
      const usageRow =
        state.dataLabUsage.find((u) => u.user_id === userId && u.usage_date === today) ?? null;
      const activeConcurrentJobs = state.analysisJobs.filter(
        (j) => j.user_id === userId && ACTIVE_QUOTA_STATUSES.has(j.status) && j.mode !== 'sample',
      ).length;
      const killSwitch =
        (state.systemSettings['scraping.kill_switch'] as
          { enabled: boolean; reason: string | null } | undefined) ?? null;
      const budgetObj = state.systemSettings['scraping.daily_global_budget_usd'] as
        { limit?: number } | undefined;
      const globalSpendTodayUsd = state.usageLedger
        .filter((l) => l.created_at.startsWith(today))
        .reduce((sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0), 0);

      return {
        policy,
        usageRow,
        activeConcurrentJobs,
        killSwitch,
        budgetLimit: typeof budgetObj?.limit === 'number' ? budgetObj.limit : null,
        globalSpendTodayUsd,
      };
    },

    async hasByokCredential(userId) {
      return store
        .readLocalState()
        .apiCredentials.some((c) => c.user_id === userId && c.provider === 'apify');
    },

    async recordLiveUsage(params) {
      await localBackend.recordLiveUsage(params);
    },
  };

  return {
    products,
    comparison,
    assistant,
    dataLab,
    admin,
    users,
    budgetQuota,
  };
}

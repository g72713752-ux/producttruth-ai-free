import { wrapUntrustedReviewPayload } from '@producttruth/ai-contracts';
import { hasLiveScrapingConfig } from '@producttruth/config';
import { TERMINAL_JOB_STATUSES, type JobStatus } from '@producttruth/shared-contracts';
import { MarketplaceResolutionError, MarketplaceResolver } from '@producttruth/scraping-contracts';
import type { ComparisonWorkflowService } from '../comparison/comparison-workflow.service';
import type { DataStoreService } from '../common/data-store.service';
import type { ProductListItem } from '../common/repositories/domain-repositories.interfaces';
import type { EvidenceService } from '../evidence/evidence.service';
import { MAX_EVIDENCE_REVIEWS, type EvidenceReviewRecord } from '../evidence/evidence.types';
import type { PipelineRunnerService } from '../jobs/pipeline-runner.service';
import type { BudgetQuotaService } from '../scraping/budget-quota.service';
import type { RegisteredAgentTool } from './agent.types';

const SAMPLE_FIXTURE_IDS = new Set([
  'amazon:b09xs7jwhh',
  'amazon:b0insuff01',
  'flipkart:mobgtagptb3vs24w',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactReview(review: EvidenceReviewRecord) {
  return {
    reviewId: review.reviewId,
    sourceId: review.sourceId,
    productId: review.productId,
    productName: review.productName,
    rating: review.rating,
    reviewDate: review.reviewDate,
    snippet: review.snippet.slice(0, 500),
    isSample: review.isSample,
    verifiedPurchase: review.verifiedPurchase,
    sourceUrl: review.sourceUrl,
    originalId: review.originalId ?? null,
    collectedAt: review.collectedAt ?? null,
    qualityClassification: review.qualityClassification ?? null,
    qualityScore: review.qualityScore ?? null,
  };
}

function outputJson(payload: unknown, wrapUntrusted = false): string {
  return wrapUntrusted ? wrapUntrustedReviewPayload(payload) : JSON.stringify(payload);
}

export function buildProductWorkflowTools(deps: {
  store: DataStoreService;
  evidence: EvidenceService;
  pipelineRunner: PipelineRunnerService;
  budgetQuota: BudgetQuotaService;
  comparison: ComparisonWorkflowService;
  agentTimeoutMs: number;
}): RegisteredAgentTool[] {
  const { store, evidence, pipelineRunner, budgetQuota, comparison, agentTimeoutMs } = deps;

  function reportProgress(
    ctx: {
      reportProgress?: (progress: {
        message?: string;
        current?: number;
        total?: number;
        unit?: string;
      }) => void;
    },
    progress: { message?: string; current?: number; total?: number; unit?: string },
  ) {
    try {
      ctx.reportProgress?.(progress);
    } catch {
      // Progress reporting must never interrupt tool execution.
    }
  }

  async function authorizedCatalog(userId: string): Promise<ProductListItem[]> {
    const items = await store.repositories.products.listProducts(userId);
    if (!items.length) return [];
    const { jobs } = await store.repositories.dataLab.listUserHistory(userId);
    const allowedListings = new Set(jobs.map((job) => job.product_listing_id));
    return items.filter(
      (item) =>
        !item.listings.length ||
        item.listings.some((listing) => allowedListings.has(listing.id)) ||
        item.isSaved,
    );
  }

  function resolveProductReferences(catalog: ProductListItem[], refs: string[]) {
    const matched: string[] = [];
    const unmatched: string[] = [];
    for (const rawRef of refs) {
      const ref = rawRef.trim().toLowerCase();
      const found = catalog.find((product) => {
        if (product.id.toLowerCase() === ref) return true;
        if (product.name.toLowerCase() === ref || product.name.toLowerCase().includes(ref)) {
          return true;
        }
        return product.listings.some(
          (listing) =>
            listing.external_product_id.toLowerCase() === ref ||
            listing.canonical_url.toLowerCase() === ref ||
            listing.canonical_url.toLowerCase().includes(ref) ||
            ref.includes(listing.canonical_url.toLowerCase()),
        );
      });
      if (found) {
        if (!matched.includes(found.id)) matched.push(found.id);
      } else {
        unmatched.push(rawRef);
      }
    }
    return { matched, unmatched };
  }

  function catalogBrief(catalog: ProductListItem[]) {
    return catalog.slice(0, 20).map((product) => ({
      productId: product.id,
      name: product.name,
      brand: product.brand,
      category: product.category,
      isSaved: product.isSaved,
      truthScore: product.latestScore?.truth_score ?? null,
      confidenceScore: product.latestScore?.confidence_score ?? null,
      eligibility: product.latestScore?.eligibility ?? 'INELIGIBLE',
      listings: product.listings.map((listing) => ({
        marketplace: listing.marketplace,
        externalProductId: listing.external_product_id,
        canonicalUrl: listing.canonical_url,
      })),
    }));
  }

  const listProducts: RegisteredAgentTool = {
    name: 'list_products',
    description:
      'List products in the user workspace that the Trust Agent is authorized to access, including productId, marketplace listings, and latest Truth Score.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional text filter for product name.' },
      },
      additionalProperties: false,
    },
    timeoutMs: 10_000,
    authorize: (ctx) => Boolean(ctx.userId),
    execute: async (args, ctx) => {
      const catalog = await authorizedCatalog(ctx.userId);
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      const filtered = query
        ? catalog.filter((product) => product.name.toLowerCase().includes(query))
        : catalog;
      return {
        success: true,
        summary: `Found ${filtered.length} authorized product(s)`,
        output: outputJson({
          success: true,
          total: filtered.length,
          products: catalogBrief(filtered),
        }),
      };
    },
  };

  const analyzeProduct: RegisteredAgentTool = {
    name: 'analyze_product',
    description:
      'Run the EMPIRIC Analyze workflow for a supported Amazon or Flipkart product URL. Creates/reuses the product listing, runs the analysis pipeline, waits for completion when possible, and returns the generated report summary plus review evidence for citations. Use whenever the user provides a product URL or asks to analyze/add a product.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full Amazon (amazon.in/com/co.uk) or Flipkart product page URL.',
        },
        mode: {
          type: 'string',
          enum: ['auto', 'sample', 'standard'],
          description:
            'auto uses the labeled sample fixture for known demo products and live browser collection otherwise.',
        },
        reviewLimit: {
          type: 'integer',
          minimum: 1,
          description:
            'Optional requested review count. Omit this for Trust Agent runs to use the full configured provider maximum (no fixed default limit). The Analyze page keeps its own default of 20.',
        },
        forceRefresh: { type: 'boolean' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    timeoutMs: Math.max(20_000, Math.min(agentTimeoutMs - 5_000, 1_800_000)),
    maxOutputChars: 80_000,
    authorize: (ctx) => Boolean(ctx.userId),
    execute: async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) {
        return {
          success: false,
          summary: 'Missing product URL',
          output: JSON.stringify({ success: false, error: 'url is required.' }),
        };
      }
      let resolved: ReturnType<typeof MarketplaceResolver.resolve>;
      try {
        resolved = MarketplaceResolver.resolve(url);
      } catch (error) {
        const message =
          error instanceof MarketplaceResolutionError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'Invalid marketplace URL.';
        return {
          success: false,
          summary: `Invalid product URL: ${message}`,
          output: JSON.stringify({ success: false, error: message }),
        };
      }

      const requestedMode = typeof args.mode === 'string' ? args.mode : 'auto';
      const fixtureKey = `${resolved.marketplace}:${resolved.externalProductId.toLowerCase()}`;
      const mode: 'sample' | 'standard' =
        requestedMode === 'sample' || requestedMode === 'standard'
          ? requestedMode
          : SAMPLE_FIXTURE_IDS.has(fixtureKey)
            ? 'sample'
            : 'standard';
      if (mode === 'standard' && !hasLiveScrapingConfig(store.config)) {
        return {
          success: false,
          summary: 'Live collection is not configured',
          output: JSON.stringify({
            success: false,
            error:
              'Live collection is not configured (Apify actor service, browser, or Stagehand). Only labeled sample fixture URLs can be analyzed in sample mode.',
          }),
        };
      }
      const configuredProviderCeiling = Math.max(
        store.config.APIFY_MAX_REVIEWS_PER_PRODUCT,
        store.config.BROWSER_MAX_REVIEWS_PER_PRODUCT,
        store.config.STAGEHAND_MAX_REVIEWS_PER_PRODUCT,
      );
      const reviewLimit =
        typeof args.reviewLimit === 'number' && Number.isFinite(args.reviewLimit)
          ? Math.max(1, Math.round(args.reviewLimit))
          : configuredProviderCeiling;
      // Trust Agent has no default review limit: when the caller does not
      // request a count, use the full configured provider capacity. The Analyze
      // page remains the place where a manual default of 20 is selected.
      const forceRefresh = args.forceRefresh === true;

      const catalog = await authorizedCatalog(ctx.userId);
      const existing = catalog.find((product) =>
        product.listings.some(
          (listing) =>
            listing.marketplace === resolved.marketplace &&
            listing.external_product_id.toLowerCase() === resolved.externalProductId.toLowerCase(),
        ),
      );
      if (existing && !forceRefresh) {
        const report = await store.repositories.products.getProductReport(existing.id);
        const lastScoreJobId = report?.truthScore?.analysis_job_id ?? null;
        const lastScoreJob = lastScoreJobId
          ? await store.repositories.dataLab.getAnalysisJobById(lastScoreJobId)
          : null;
        const completedScoreJob =
          lastScoreJob &&
          (lastScoreJob.status === 'COMPLETED' || lastScoreJob.status === 'PARTIAL');
        // Reuse only when the stored report is internally consistent and its
        // completed analysis actually covered the requested review limit.
        // Otherwise re-run so Trust Agent (which defaults to full provider
        // capacity when reviewLimit is omitted) does not silently reuse an old
        // 20-review snapshot or a failed run's leftover review rows.
        const reusable =
          Boolean(report && report.truthScore && completedScoreJob) &&
          report!.reviewVolume.totalStored > 0 &&
          report!.reviewVolume.totalStored <= report!.reviewVolume.collected &&
          (lastScoreJob?.requested_review_limit ?? 0) >= reviewLimit;
        if (reusable && report) {
          const retrieved = await evidence.retrieve({
            productIds: [existing.id],
            question: '',
            broad: true,
            limit: MAX_EVIDENCE_REVIEWS,
          });
          return {
            success: true,
            summary: `Product already analyzed: ${report.product.name} (${report.reviewVolume.totalStored} stored reviews)`,
            output: outputJson(
              {
                success: true,
                reused: true,
                jobId: report.truthScore?.analysis_job_id ?? null,
                status: 'COMPLETED',
                productId: existing.id,
                productReport: {
                  product: report.product,
                  listings: report.listings,
                  isSampleData: report.isSampleData,
                  truthScore: report.truthScore,
                  reviewVolume: report.reviewVolume,
                  sentimentOverview: report.sentimentOverview,
                  qualityOverview: report.qualityOverview,
                  aspectSummaries: report.aspectSummaries,
                  insights: report.insights,
                },
                evidenceCoverage: retrieved.reviewVolume,
                reviews: retrieved.candidateReviews.map(compactReview),
              },
              true,
            ),
            evidence: retrieved.candidateReviews,
            productIds: [existing.id],
          };
        }
      }

      let jobId = '';
      let productId = '';
      try {
        await budgetQuota.assertCanStartAnalysis({
          userId: ctx.userId,
          mode,
          requestedReviewLimit: reviewLimit,
        });
        const created = await store.repositories.dataLab.createScrapeAnalysisJob({
          userId: ctx.userId,
          marketplace: resolved.marketplace,
          countryCode: resolved.countryCode,
          externalProductId: resolved.externalProductId,
          canonicalUrl: resolved.canonicalUrl,
          currency: resolved.currency ?? null,
          mode,
          reviewLimit,
        });
        jobId = created.jobId;
        productId = created.productId;
        await pipelineRunner.enqueueAnalysisJob(jobId);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to start analysis.';
        return {
          success: false,
          summary: `Analyze failed to start: ${message}`,
          output: JSON.stringify({ success: false, error: message }),
        };
      }

      const waitLimitMs = Math.max(15_000, Math.min(agentTimeoutMs - 8_000, 1_790_000));
      const startedAt = Date.now();
      const statusNarration: Record<string, string> = {
        QUEUED: 'Waiting to collect reviews...',
        VALIDATING: 'Validating the product listing...',
        SCRAPING: 'Collecting customer reviews...',
        INGESTING: 'Organizing collected reviews...',
        NORMALIZING: 'Cleaning review data...',
        DEDUPLICATING: 'Removing duplicate reviews...',
        ANALYZING: 'Analyzing review evidence...',
        SCORING: 'Scoring product evidence...',
      };
      let lastProgressKey = '';
      const reportJobProgress = (currentJob: NonNullable<typeof job>) => {
        const total = Math.max(1, Math.round(currentJob.requested_review_limit || reviewLimit));
        const collected = Math.max(
          0,
          Math.min(total, Math.round(currentJob.collected_review_count || 0)),
        );
        const message = statusNarration[currentJob.status] ?? 'Analyzing product information...';
        const key = `${currentJob.status}:${collected}:${total}`;
        if (key === lastProgressKey) return;
        lastProgressKey = key;
        reportProgress(ctx, {
          message,
          current: collected,
          total,
          unit: 'reviews',
        });
      };
      let job = await store.repositories.dataLab.getAnalysisJobById(jobId);
      if (job) reportJobProgress(job);
      while (job && !TERMINAL_JOB_STATUSES.has(job.status as JobStatus)) {
        if (ctx.signal.aborted) {
          return {
            success: false,
            summary: 'Analysis cancelled',
            output: JSON.stringify({ success: false, jobId, status: 'CANCELLED' }),
          };
        }
        if (Date.now() - startedAt > waitLimitMs) {
          return {
            success: false,
            summary: `Analysis still ${job.status}`,
            output: JSON.stringify({
              success: false,
              jobId,
              productId,
              status: job.status,
              error: 'Analysis is still running and did not finish within the tool time limit.',
            }),
          };
        }
        await sleep(250);
        job = await store.repositories.dataLab.getAnalysisJobById(jobId);
        if (job) reportJobProgress(job);
      }

      if (!job) {
        return {
          success: false,
          summary: 'Analysis job not found',
          output: JSON.stringify({ success: false, jobId, error: 'Analysis job not found.' }),
        };
      }
      if (job.status === 'FAILED' || job.status === 'CANCELLED') {
        const message = job.error_message ?? `Analysis ended with status ${job.status}.`;
        return {
          success: false,
          summary: `Analyze failed: ${message}`,
          output: JSON.stringify({
            success: false,
            jobId,
            productId,
            status: job.status,
            error: message,
          }),
        };
      }

      const report = await store.repositories.products.getProductReport(productId);
      if (!report) {
        return {
          success: false,
          summary: 'Analysis finished but no product report was found',
          output: JSON.stringify({
            success: false,
            jobId,
            productId,
            status: job.status,
            error: 'Product report unavailable after analysis.',
          }),
        };
      }
      const retrieved = await evidence.retrieve({
        productIds: [productId],
        question: '',
        broad: true,
        limit: MAX_EVIDENCE_REVIEWS,
      });
      return {
        success: true,
        summary: `Analyzed ${report.product.name} (${job.status}) with ${retrieved.candidateReviews.length} qualified evidence record(s)`,
        output: outputJson(
          {
            success: true,
            reused: false,
            jobId,
            status: job.status,
            productId,
            productReport: {
              product: report.product,
              listings: report.listings,
              isSampleData: report.isSampleData,
              truthScore: report.truthScore,
              reviewVolume: report.reviewVolume,
              sentimentOverview: report.sentimentOverview,
              qualityOverview: report.qualityOverview,
              aspectSummaries: report.aspectSummaries,
              insights: report.insights,
            },
            evidenceCoverage: retrieved.reviewVolume,
            reviews: retrieved.candidateReviews.map(compactReview),
          },
          true,
        ),
        evidence: retrieved.candidateReviews,
        productIds: [productId],
      };
    },
  };

  const searchEvidence: RegisteredAgentTool = {
    name: 'search_evidence',
    description:
      'Retrieve stored Amazon/Flipkart review evidence, Truth Scores, and aspect statistics for authorized products. Use when answering product questions or when evidence for a follow-up is needed.',
    parameters: {
      type: 'object',
      properties: {
        productIds: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 4,
          description: 'Authorized product UUIDs to search.',
        },
        products: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 4,
          description: 'Product names, IDs, or listing URLs/IDs to resolve.',
        },
        question: { type: 'string', description: 'What to search for in the reviews.' },
        sources: {
          type: 'array',
          items: { type: 'string', enum: ['amazon', 'flipkart'] },
          maxItems: 2,
        },
        limit: { type: 'integer', minimum: 1, maximum: MAX_EVIDENCE_REVIEWS },
      },
      additionalProperties: false,
    },
    timeoutMs: 20_000,
    maxOutputChars: 80_000,
    authorize: (ctx) => Boolean(ctx.userId),
    execute: async (args, ctx) => {
      const catalog = await authorizedCatalog(ctx.userId);
      const refs: string[] = [];
      if (Array.isArray(args.productIds)) {
        refs.push(...args.productIds.filter((id): id is string => typeof id === 'string'));
      }
      if (Array.isArray(args.products)) {
        refs.push(...args.products.filter((id): id is string => typeof id === 'string'));
      }
      if (!refs.length && ctx.currentProductIds?.length) refs.push(...ctx.currentProductIds);
      if (!refs.length) {
        return {
          success: false,
          summary: 'No product selected for evidence search',
          output: outputJson({
            success: false,
            error: 'Specify productIds/products or select a stored product.',
            availableProducts: catalogBrief(catalog),
          }),
        };
      }
      const { matched, unmatched } = resolveProductReferences(catalog, refs);
      if (!matched.length) {
        return {
          success: false,
          summary: 'No matching authorized product found',
          output: outputJson({
            success: false,
            error: 'None of the requested products are available in this workspace.',
            unmatched,
            availableProducts: catalogBrief(catalog),
          }),
        };
      }
      const question =
        typeof args.question === 'string' && args.question.trim()
          ? args.question.trim()
          : (ctx.currentQuestion ?? '');
      const requestedSources = Array.isArray(args.sources)
        ? args.sources.filter(
            (source): source is 'amazon' | 'flipkart' =>
              source === 'amazon' || source === 'flipkart',
          )
        : [];
      const productSources = new Set(
        catalog
          .filter((product) => matched.includes(product.id))
          .flatMap((product) => product.listings.map((listing) => listing.marketplace)),
      );
      const sources = requestedSources.length
        ? requestedSources
        : productSources.size
          ? Array.from(productSources)
          : [];
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.min(MAX_EVIDENCE_REVIEWS, Math.max(1, Math.round(args.limit)))
          : MAX_EVIDENCE_REVIEWS;
      try {
        reportProgress(ctx, {
          message: `Extracting reviews from ${matched.length} product${matched.length === 1 ? '' : 's'}...`,
        });
        const retrieved = await evidence.retrieve({
          productIds: matched,
          question,
          sourceIds: sources.length ? sources : undefined,
          broad: !question,
          limit,
        });
        return {
          success: true,
          summary: `Retrieved ${retrieved.candidateReviews.length} evidence record(s) for ${matched.length} product(s)`,
          output: outputJson(
            {
              success: true,
              productIds: matched,
              unmatched,
              truthScores: retrieved.truthScores,
              aspectStats: retrieved.aspectStats,
              evidenceCoverage: retrieved.reviewVolume,
              sourceIds: retrieved.sourceIds,
              sourceSelection: retrieved.sourceSelection,
              reviews: retrieved.candidateReviews.map(compactReview),
            },
            true,
          ),
          evidence: retrieved.candidateReviews,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Evidence retrieval failed.';
        return {
          success: false,
          summary: `Evidence retrieval failed: ${message}`,
          output: JSON.stringify({ success: false, error: message }),
        };
      }
    },
  };

  const compareProducts: RegisteredAgentTool = {
    name: 'compare_products',
    description:
      'Run the EMPIRIC product comparison workflow for 2 to 5 authorized products. Accepts product IDs, product names, listing URLs, or marketplace product IDs.',
    parameters: {
      type: 'object',
      properties: {
        products: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
        },
        productIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
        },
        title: { type: 'string' },
      },
      additionalProperties: false,
    },
    timeoutMs: 30_000,
    maxOutputChars: 80_000,
    authorize: (ctx) => Boolean(ctx.userId),
    execute: async (args, ctx) => {
      const catalog = await authorizedCatalog(ctx.userId);
      const refs: string[] = [];
      if (Array.isArray(args.productIds)) {
        refs.push(...args.productIds.filter((id): id is string => typeof id === 'string'));
      }
      if (Array.isArray(args.products)) {
        refs.push(...args.products.filter((id): id is string => typeof id === 'string'));
      }
      if (!refs.length && ctx.currentProductIds?.length) refs.push(...ctx.currentProductIds);
      const { matched, unmatched } = resolveProductReferences(catalog, refs);
      const uniqueIds = Array.from(new Set(matched));
      if (uniqueIds.length < 2) {
        return {
          success: false,
          summary: 'At least 2 authorized products are required to compare',
          output: outputJson({
            success: false,
            error: 'Resolve at least 2 distinct authorized products before comparing.',
            matchedProductIds: uniqueIds,
            unmatched,
            availableProducts: catalogBrief(catalog),
          }),
        };
      }
      try {
        reportProgress(ctx, { message: `Comparing ${uniqueIds.length} products...` });
        const result = await comparison.createComparison(ctx.userId, {
          productIds: uniqueIds,
          ...(typeof args.title === 'string' && args.title.trim()
            ? { title: args.title.trim() }
            : {}),
        });
        const summary = result.summary as {
          confidenceGapWarning: string | null;
          recommendedProductId: string | null;
          products: Array<{
            productId: string;
            name: string;
            category: string | null;
            marketplaces: Array<{
              marketplace: string;
              countryCode: string;
              externalProductId: string;
              canonicalUrl: string;
            }>;
            truthScore: number | null;
            confidenceScore: number;
            eligibility: string;
            qualifiedReviewCount: number;
            aspects: unknown[];
            topComplaints: Array<{ title: string; summary: string; reviewIds: string[] }>;
          }>;
        };
        const supportingEvidence = (
          result.supportingEvidence as Array<{ productId: string; records: EvidenceReviewRecord[] }>
        ).flatMap((entry) => entry.records);
        return {
          success: true,
          summary: `Compared ${uniqueIds.length} products (${result.compatibility_status})`,
          output: outputJson(
            {
              success: true,
              comparisonId: result.id,
              compatibilityStatus: result.compatibility_status,
              compatibilityWarning: result.compatibility_warning,
              confidenceGapWarning: summary.confidenceGapWarning,
              recommendedProductId: summary.recommendedProductId,
              products: summary.products,
              unmatched,
              reviews: supportingEvidence.map(compactReview),
            },
            true,
          ),
          evidence: supportingEvidence,
          productIds: uniqueIds,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Comparison failed.';
        return {
          success: false,
          summary: `Comparison failed: ${message}`,
          output: JSON.stringify({ success: false, error: message }),
        };
      }
    },
  };

  return [listProducts, analyzeProduct, searchEvidence, compareProducts];
}

import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';

@ApiTags('products')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('products')
export class ProductsController {
  constructor(private readonly store: DataStoreService) {}

  @Get()
  @ApiOperation({ summary: 'List analyzed products with latest Truth Scores' })
  listProducts(@CurrentUser() user: AuthUserContext) {
    const state = this.store.readLocalState();
    const products = state.products.map((product) => {
      const listings = state.productListings.filter((l) => l.product_id === product.id);
      const latestScore = state.truthScores
        .filter((t) => t.product_id === product.id)
        .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];
      const isSaved = state.savedProducts.some(
        (s) => s.user_id === user.userId && s.product_id === product.id,
      );
      const latestAnalysisJobId = latestScore?.analysis_job_id;
      const latestAnalyses = latestAnalysisJobId
        ? state.reviewAnalyses.filter(
            (analysis) => analysis.analysis_job_id === latestAnalysisJobId,
          )
        : [];
      const painPoints = latestAnalysisJobId
        ? state.productInsights
            .filter(
              (insight) =>
                insight.product_id === product.id &&
                insight.analysis_job_id === latestAnalysisJobId &&
                insight.insight_type === 'WEAKNESS',
            )
            .sort((a, b) => b.review_ids.length - a.review_ids.length)
            .slice(0, 2)
            .map((insight) => ({
              title: insight.title,
              summary: insight.summary,
              citationCount: insight.review_ids.length,
              reviewId: insight.review_ids[0] ?? null,
            }))
        : [];

      return {
        ...product,
        listings,
        latestScore: latestScore ?? null,
        latestAnalysis: latestScore
          ? {
              reviewCount: latestAnalyses.length,
              positiveReviewCount: latestAnalyses.filter(
                (analysis) => analysis.sentiment_label === 'POSITIVE',
              ).length,
              negativeReviewCount: latestAnalyses.filter(
                (analysis) => analysis.sentiment_label === 'NEGATIVE',
              ).length,
              painPoints,
            }
          : null,
        isSaved,
      };
    });

    return { items: products, total: products.length };
  }

  @Get('saved')
  @ApiOperation({ summary: 'List products saved by the authenticated user' })
  listSaved(@CurrentUser() user: AuthUserContext) {
    const state = this.store.readLocalState();
    const saved = state.savedProducts
      .filter((s) => s.user_id === user.userId)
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

    return { items: saved, total: saved.length };
  }

  @Post(':id/save')
  @ApiOperation({ summary: 'Save a product for quick access' })
  saveProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    const state = this.store.readLocalState();
    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const existing = state.savedProducts.find(
      (s) => s.user_id === user.userId && s.product_id === productId,
    );
    if (existing) return existing;

    return this.store.mutateLocalState((s) => {
      const row = {
        id: this.store.newId(),
        user_id: user.userId,
        product_id: productId,
        notes: null,
        created_at: new Date().toISOString(),
      };
      s.savedProducts.push(row);
      return row;
    });
  }

  @Delete(':id/save')
  @ApiOperation({ summary: 'Remove a product from saved list' })
  unsaveProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    this.store.mutateLocalState((s) => {
      s.savedProducts = s.savedProducts.filter(
        (row) => !(row.user_id === user.userId && row.product_id === productId),
      );
    });
    return { removed: true };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get product metadata and marketplace listings' })
  getProduct(@Param('id') productId: string) {
    const state = this.store.readLocalState();
    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const listings = state.productListings.filter((l) => l.product_id === product.id);
    return { product, listings };
  }

  @Get(':id/report')
  @ApiOperation({ summary: 'Get persisted ProductTruth report with evidence references' })
  getProductReport(@Param('id') productId: string) {
    const state = this.store.readLocalState();
    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const listings = state.productListings.filter((l) => l.product_id === productId);
    const listingIds = new Set(listings.map((l) => l.id));

    const truthScore = state.truthScores
      .filter((t) => t.product_id === productId)
      .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];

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
      truthScore: truthScore ?? null,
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
  }

  @Get(':id/report.csv')
  @ApiOperation({ summary: 'Export persisted ProductTruth report and review evidence as CSV' })
  exportProductReportCsv(@Param('id') productId: string, @Res() response: Response) {
    const state = this.store.readLocalState();
    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const listings = state.productListings.filter((l) => l.product_id === productId);
    const listingById = new Map(listings.map((listing) => [listing.id, listing]));
    const truthScore = state.truthScores
      .filter((score) => score.product_id === productId)
      .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];
    const jobId = truthScore?.analysis_job_id;

    const header = [
      'product_id',
      'product_name',
      'truth_score',
      'truth_score_confidence',
      'review_id',
      'source_review_id',
      'marketplace',
      'rating',
      'rating_scale',
      'title',
      'review_text',
      'review_date',
      'verified_purchase',
      'helpful_votes',
      'variant',
      'source_url',
      'is_sample',
      'quality_classification',
      'quality_score',
      'quality_reasons',
      'sentiment_label',
      'sentiment_confidence',
      'analysis_provider',
      'analysis_model',
      'aspect_evidence',
      'matched_report_insights',
    ];
    const rows = state.reviews
      .filter((review) => listingById.has(review.product_listing_id))
      .sort((a, b) => (b.review_date ?? '').localeCompare(a.review_date ?? ''))
      .map((review) => {
        const listing = listingById.get(review.product_listing_id)!;
        const quality = state.reviewQualityChecks.find(
          (check) => check.review_id === review.id && (!jobId || check.analysis_job_id === jobId),
        );
        const analysis = state.reviewAnalyses.find(
          (item) => item.review_id === review.id && (!jobId || item.analysis_job_id === jobId),
        );
        const reviewAspects = analysis
          ? state.reviewAspects
              .filter(
                (aspect) =>
                  aspect.review_id === review.id && aspect.review_analysis_id === analysis.id,
              )
              .map((aspect) => ({
                aspect: aspect.normalized_aspect,
                sentiment: aspect.sentiment_label,
                evidenceSnippet: aspect.evidence_snippet,
                confidence: aspect.confidence,
              }))
          : [];
        const matchedInsights = state.productInsights
          .filter(
            (insight) =>
              insight.product_id === productId &&
              (!jobId || insight.analysis_job_id === jobId) &&
              insight.review_ids.includes(review.id),
          )
          .map((insight) => ({
            type: insight.insight_type,
            title: insight.title,
            summary: insight.summary,
            evidenceSnippets: insight.evidence_snippets,
          }));

        return [
          product.id,
          product.name,
          truthScore?.truth_score,
          truthScore?.confidence_score,
          review.id,
          review.source_review_id,
          listing.marketplace,
          review.rating,
          review.rating_scale,
          review.title,
          review.review_text,
          review.review_date,
          review.verified_purchase,
          review.helpful_votes,
          review.variant,
          review.source_url,
          review.is_sample,
          quality?.classification,
          quality?.quality_score,
          quality?.reason_codes,
          analysis?.sentiment_label,
          analysis?.confidence,
          analysis?.provider_id,
          analysis?.model,
          reviewAspects,
          matchedInsights,
        ];
      });
    const csv = [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
    const safeProductId = product.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    response
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="producttruth-report-${safeProductId}.csv"`,
      )
      .send(`\uFEFF${csv}`);
  }

  @Get(':id/reviews')
  @ApiOperation({ summary: 'Search and filter persisted reviews with model vs source attribution' })
  getProductReviews(
    @Param('id') productId: string,
    @Query('search') search?: string,
    @Query('reviewId') reviewId?: string,
    @Query('rating') rating?: string,
    @Query('sentiment') sentiment?: string,
    @Query('aspect') aspect?: string,
    @Query('quality') quality?: string,
    @Query('verifiedOnly') verifiedOnly?: string,
    @Query('sort') sort = 'date_desc',
    @Query('page') pageRaw = '1',
    @Query('pageSize') pageSizeRaw = '20',
  ) {
    const state = this.store.readLocalState();
    const listingIds = new Set(
      state.productListings.filter((l) => l.product_id === productId).map((l) => l.id),
    );
    if (listingIds.size === 0) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }

    const page = Math.max(1, Number.parseInt(pageRaw, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(pageSizeRaw, 10) || 20));

    let enriched = state.reviews
      .filter((r) => listingIds.has(r.product_listing_id))
      .map((r) => {
        const qualityCheck = state.reviewQualityChecks.find((q) => q.review_id === r.id);
        const analysis = state.reviewAnalyses.find((a) => a.review_id === r.id);
        const aspects = state.reviewAspects.filter((ra) => ra.review_id === r.id);
        return {
          // Source marketplace fields
          source: {
            id: r.id,
            sourceReviewId: r.source_review_id,
            rating: r.rating,
            ratingScale: r.rating_scale,
            title: r.title,
            text: r.review_text,
            reviewDate: r.review_date,
            verifiedPurchase: r.verified_purchase,
            helpfulVotes: r.helpful_votes,
            variant: r.variant,
            sourceUrl: r.source_url,
            isSample: r.is_sample,
          },
          // Model & deterministic quality classifications (kept clearly separate from source fields)
          classification: {
            qualityClassification: qualityCheck?.classification ?? 'UNCERTAIN',
            qualityScore: qualityCheck?.quality_score ?? null,
            qualityReasons: qualityCheck?.reason_codes ?? [],
            sentimentLabel: analysis?.sentiment_label ?? 'UNCERTAIN',
            sentimentConfidence: analysis?.confidence ?? null,
            providerId: analysis?.provider_id ?? null,
            model: analysis?.model ?? null,
            aspects: aspects.map((a) => ({
              aspect: a.normalized_aspect,
              sentiment: a.sentiment_label,
              evidenceSnippet: a.evidence_snippet,
              confidence: a.confidence,
            })),
          },
        };
      });

    if (reviewId) {
      enriched = enriched.filter((item) => item.source.id === reviewId);
    }

    if (search) {
      const q = search.toLowerCase();
      enriched = enriched.filter(
        (item) =>
          (item.source.title ?? '').toLowerCase().includes(q) ||
          (item.source.text ?? '').toLowerCase().includes(q),
      );
    }

    if (rating) {
      const num = Number.parseFloat(rating);
      if (!Number.isNaN(num)) {
        enriched = enriched.filter((item) => item.source.rating === num);
      }
    }

    if (sentiment) {
      enriched = enriched.filter(
        (item) => item.classification.sentimentLabel === sentiment.toUpperCase(),
      );
    }

    if (aspect) {
      enriched = enriched.filter((item) =>
        item.classification.aspects.some((a) => a.aspect === aspect.toLowerCase()),
      );
    }

    if (quality) {
      enriched = enriched.filter(
        (item) => item.classification.qualityClassification === quality.toUpperCase(),
      );
    }

    if (verifiedOnly === 'true') {
      enriched = enriched.filter((item) => item.source.verifiedPurchase === true);
    }

    if (sort === 'rating_desc') {
      enriched.sort((a, b) => (b.source.rating ?? 0) - (a.source.rating ?? 0));
    } else if (sort === 'rating_asc') {
      enriched.sort((a, b) => (a.source.rating ?? 0) - (b.source.rating ?? 0));
    } else if (sort === 'helpful_desc') {
      enriched.sort((a, b) => (b.source.helpfulVotes ?? 0) - (a.source.helpfulVotes ?? 0));
    } else {
      enriched.sort((a, b) => (b.source.reviewDate ?? '').localeCompare(a.source.reviewDate ?? ''));
    }

    const total = enriched.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const items = enriched.slice((page - 1) * pageSize, page * pageSize);

    return { items, total, page, pageSize, totalPages };
  }

  @Get(':id/aspects')
  @ApiOperation({ summary: 'Get aspect-level satisfaction breakdown for a product' })
  getProductAspects(@Param('id') productId: string) {
    const state = this.store.readLocalState();
    const latestScore = state.truthScores
      .filter((t) => t.product_id === productId)
      .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];

    const aspects = latestScore
      ? state.productAspectSummaries.filter(
          (a) => a.product_id === productId && a.analysis_job_id === latestScore.analysis_job_id,
        )
      : [];

    return { items: aspects };
  }

  @Get(':id/score-history')
  @ApiOperation({ summary: 'Get persisted Truth Score snapshots over time' })
  getScoreHistory(@Param('id') productId: string) {
    const snapshots = this.store
      .readLocalState()
      .scoreSnapshots.filter((s) => s.product_id === productId)
      .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
    return { items: snapshots };
  }
}

function buildReviewTimeline(
  reviews: Array<{ review_date: string | null; rating: number | null }>,
) {
  const buckets = new Map<
    string,
    { month: string; count: number; ratingSum: number; ratedCount: number }
  >();
  for (const r of reviews) {
    if (!r.review_date) continue;
    const month = r.review_date.slice(0, 7);
    const current = buckets.get(month) ?? { month, count: 0, ratingSum: 0, ratedCount: 0 };
    current.count += 1;
    if (typeof r.rating === 'number') {
      current.ratingSum += r.rating;
      current.ratedCount += 1;
    }
    buckets.set(month, current);
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((b) => ({
      month: b.month,
      count: b.count,
      averageRating: b.ratedCount > 0 ? Math.round((b.ratingSum / b.ratedCount) * 100) / 100 : null,
    }));
}

function escapeCsvCell(value: unknown): string {
  const raw =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const safe = /^[\t\r ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

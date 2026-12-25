import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnalysisJobRow,
  Database,
  ProductAspectSummaryRow,
  ProductComparisonRow,
  ProductInsightRow,
  ProductListingRow,
  ProductRow,
  ReviewAnalysisRow,
  ReviewAspectRow,
  ReviewQualityCheckRow,
  ReviewRow,
  SavedProductRow,
  ScoreSnapshotRow,
  TruthScoreRow,
} from '@producttruth/database-types';
import { assertNoDbError } from '@producttruth/worker/pipeline';
import type {
  IComparisonRepository,
  IProductsRepository,
  ProductListItem,
  ProductReviewsPage,
  ProductReviewsQuery,
} from './domain-repositories.interfaces';
import {
  buildEnrichedReviewItems,
  buildReviewTimeline,
  filterAndPaginateEnrichedReviews,
} from './product-utils';

export class SupabaseCatalogRepository implements IProductsRepository, IComparisonRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

  async listProducts(userId: string): Promise<ProductListItem[]> {
    const [prodRes, listRes, scoreRes, savedRes] = await Promise.all([
      this.client.from('products').select('*').order('updated_at', { ascending: false }),
      this.client.from('product_listings').select('*'),
      this.client.from('truth_scores').select('*').order('calculated_at', { ascending: false }),
      this.client.from('saved_products').select('product_id').eq('user_id', userId),
    ]);

    assertNoDbError('products', 'list', prodRes.error);
    assertNoDbError('product_listings', 'list', listRes.error);
    assertNoDbError('truth_scores', 'list', scoreRes.error);
    assertNoDbError('saved_products', 'list_user_saved', savedRes.error);

    const listings = (listRes.data ?? []) as ProductListingRow[];
    const scores = (scoreRes.data ?? []) as TruthScoreRow[];
    const savedSet = new Set(
      ((savedRes.data ?? []) as Array<{ product_id: string }>).map((s) => s.product_id),
    );

    return ((prodRes.data ?? []) as ProductRow[]).map((product) => ({
      ...product,
      listings: listings.filter((l) => l.product_id === product.id),
      latestScore: scores.find((s) => s.product_id === product.id) ?? null,
      isSaved: savedSet.has(product.id),
    }));
  }

  async listSavedProducts(userId: string) {
    const { data: savedRows, error: savedErr } = await this.client
      .from('saved_products')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    assertNoDbError('saved_products', 'select_by_user', savedErr);

    const saved = (savedRows ?? []) as SavedProductRow[];
    if (saved.length === 0) return [];

    const productIds = saved.map((s) => s.product_id);
    const [prodRes, scoreRes] = await Promise.all([
      this.client.from('products').select('*').in('id', productIds),
      this.client
        .from('truth_scores')
        .select('*')
        .in('product_id', productIds)
        .order('calculated_at', { ascending: false }),
    ]);
    assertNoDbError('products', 'select_saved', prodRes.error);
    assertNoDbError('truth_scores', 'select_saved', scoreRes.error);

    const products = (prodRes.data ?? []) as ProductRow[];
    const scores = (scoreRes.data ?? []) as TruthScoreRow[];

    return saved.map((s) => ({
      ...s,
      product: products.find((p) => p.id === s.product_id) ?? null,
      latestScore: scores.find((t) => t.product_id === s.product_id) ?? null,
    }));
  }

  async saveProduct(userId: string, productId: string) {
    const { data: product, error: prodErr } = await this.client
      .from('products')
      .select('id')
      .eq('id', productId)
      .maybeSingle();
    assertNoDbError('products', 'select_exists', prodErr);
    if (!product) return null;

    const { data: existing, error: existErr } = await this.client
      .from('saved_products')
      .select('*')
      .eq('user_id', userId)
      .eq('product_id', productId)
      .maybeSingle();
    assertNoDbError('saved_products', 'select_existing', existErr);
    if (existing) return existing as SavedProductRow;

    const { data: inserted, error: insErr } = await this.client
      .from('saved_products')
      .insert({
        id: randomUUID(),
        user_id: userId,
        product_id: productId,
        notes: null,
        created_at: new Date().toISOString(),
      })
      .select('*')
      .single();
    assertNoDbError('saved_products', 'insert', insErr);
    return inserted as SavedProductRow;
  }

  async unsaveProduct(userId: string, productId: string): Promise<void> {
    const { error } = await this.client
      .from('saved_products')
      .delete()
      .eq('user_id', userId)
      .eq('product_id', productId);
    assertNoDbError('saved_products', 'delete', error);
  }

  async getProductWithListings(productId: string) {
    const { data: product, error: prodErr } = await this.client
      .from('products')
      .select('*')
      .eq('id', productId)
      .maybeSingle();
    assertNoDbError('products', 'select_by_id', prodErr);
    if (!product) return null;

    const { data: listings, error: listErr } = await this.client
      .from('product_listings')
      .select('*')
      .eq('product_id', productId);
    assertNoDbError('product_listings', 'select_by_product', listErr);

    return {
      product: product as ProductRow,
      listings: (listings ?? []) as ProductListingRow[],
    };
  }

  async getProductReport(productId: string) {
    const found = await this.getProductWithListings(productId);
    if (!found) return null;

    const { product, listings } = found;
    const listingIds = listings.map((l) => l.id);

    const { data: latestScores, error: scoreErr } = await this.client
      .from('truth_scores')
      .select('*')
      .eq('product_id', productId)
      .order('calculated_at', { ascending: false })
      .limit(1);
    assertNoDbError('truth_scores', 'select_latest', scoreErr);
    const truthScore = ((latestScores ?? [])[0] as TruthScoreRow | undefined) ?? null;
    const jobId = truthScore?.analysis_job_id;

    const [aspectRes, insightRes, reviewsRes, jobRes] = await Promise.all([
      jobId
        ? this.client
            .from('product_aspect_summaries')
            .select('*')
            .eq('product_id', productId)
            .eq('analysis_job_id', jobId)
        : Promise.resolve({ data: [], error: null }),
      jobId
        ? this.client
            .from('product_insights')
            .select('*')
            .eq('product_id', productId)
            .eq('analysis_job_id', jobId)
        : Promise.resolve({ data: [], error: null }),
      listingIds.length > 0
        ? this.client.from('reviews').select('*').in('product_listing_id', listingIds)
        : Promise.resolve({ data: [], error: null }),
      jobId
        ? this.client.from('analysis_jobs').select('*').eq('id', jobId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    assertNoDbError('product_aspect_summaries', 'select_report', aspectRes.error);
    assertNoDbError('product_insights', 'select_report', insightRes.error);
    assertNoDbError('reviews', 'select_report', reviewsRes.error);
    assertNoDbError('analysis_jobs', 'select_report', jobRes.error);

    const productReviews = (reviewsRes.data ?? []) as ReviewRow[];
    const reviewIds = productReviews.map((r) => r.id);

    const [qcRes, raRes] =
      reviewIds.length > 0
        ? await Promise.all([
            jobId
              ? this.client
                  .from('review_quality_checks')
                  .select('*')
                  .in('review_id', reviewIds)
                  .eq('analysis_job_id', jobId)
              : this.client.from('review_quality_checks').select('*').in('review_id', reviewIds),
            jobId
              ? this.client
                  .from('review_analyses')
                  .select('*')
                  .in('review_id', reviewIds)
                  .eq('analysis_job_id', jobId)
              : this.client.from('review_analyses').select('*').in('review_id', reviewIds),
          ])
        : [
            { data: [], error: null },
            { data: [], error: null },
          ];

    assertNoDbError('review_quality_checks', 'select_report', qcRes.error);
    assertNoDbError('review_analyses', 'select_report', raRes.error);

    const qualityChecks = (qcRes.data ?? []) as ReviewQualityCheckRow[];
    const analyses = (raRes.data ?? []) as ReviewAnalysisRow[];
    const job = (jobRes.data as AnalysisJobRow | null) ?? null;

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
      aspectSummaries: (aspectRes.data ?? []) as ProductAspectSummaryRow[],
      insights: (insightRes.data ?? []) as ProductInsightRow[],
      timeline: buildReviewTimeline(productReviews),
    };
  }

  async getProductReviews(
    productId: string,
    query: ProductReviewsQuery,
  ): Promise<ProductReviewsPage | null> {
    const { data: listings, error: listErr } = await this.client
      .from('product_listings')
      .select('id')
      .eq('product_id', productId);
    assertNoDbError('product_listings', 'select_ids', listErr);

    const listingIds = ((listings ?? []) as Array<{ id: string }>).map((l) => l.id);
    if (listingIds.length === 0) return null;

    const { data: reviewRows, error: revErr } = await this.client
      .from('reviews')
      .select('*')
      .in('product_listing_id', listingIds);
    assertNoDbError('reviews', 'select_by_listings', revErr);
    const reviews = (reviewRows ?? []) as ReviewRow[];
    const reviewIds = reviews.map((r) => r.id);

    if (reviewIds.length === 0) {
      return filterAndPaginateEnrichedReviews([], query);
    }

    const [qcRes, raRes, aspRes] = await Promise.all([
      this.client
        .from('review_quality_checks')
        .select('*')
        .in('review_id', reviewIds)
        .order('created_at', { ascending: false }),
      this.client
        .from('review_analyses')
        .select('*')
        .in('review_id', reviewIds)
        .order('analyzed_at', { ascending: false }),
      this.client.from('review_aspects').select('*').in('review_id', reviewIds),
    ]);

    assertNoDbError('review_quality_checks', 'select_by_reviews', qcRes.error);
    assertNoDbError('review_analyses', 'select_by_reviews', raRes.error);
    assertNoDbError('review_aspects', 'select_by_reviews', aspRes.error);

    const enriched = buildEnrichedReviewItems({
      reviews,
      qualityChecks: (qcRes.data ?? []) as ReviewQualityCheckRow[],
      analyses: (raRes.data ?? []) as ReviewAnalysisRow[],
      aspects: (aspRes.data ?? []) as ReviewAspectRow[],
    });

    return filterAndPaginateEnrichedReviews(enriched, query);
  }

  async getProductAspects(productId: string): Promise<ProductAspectSummaryRow[]> {
    const { data: scores, error: scoreErr } = await this.client
      .from('truth_scores')
      .select('analysis_job_id')
      .eq('product_id', productId)
      .order('calculated_at', { ascending: false })
      .limit(1);
    assertNoDbError('truth_scores', 'select_latest_job', scoreErr);
    const latestJobId = (scores ?? [])[0]?.analysis_job_id;
    if (!latestJobId) return [];

    const { data, error } = await this.client
      .from('product_aspect_summaries')
      .select('*')
      .eq('product_id', productId)
      .eq('analysis_job_id', latestJobId);
    assertNoDbError('product_aspect_summaries', 'select_by_job', error);
    return (data ?? []) as ProductAspectSummaryRow[];
  }

  async getScoreHistory(productId: string): Promise<ScoreSnapshotRow[]> {
    const { data, error } = await this.client
      .from('score_snapshots')
      .select('*')
      .eq('product_id', productId)
      .order('recorded_at', { ascending: false });
    assertNoDbError('score_snapshots', 'select_history', error);
    return (data ?? []) as ScoreSnapshotRow[];
  }

  async loadProductsForComparison(productIds: string[]) {
    const entries: Array<{
      product: ProductRow;
      listings: ProductListingRow[];
      truthScore: TruthScoreRow | null;
      aspects: ProductAspectSummaryRow[];
      weaknesses: ProductInsightRow[];
      strengths: ProductInsightRow[];
    }> = [];

    for (const pid of productIds) {
      const found = await this.getProductWithListings(pid);
      if (!found) {
        return { missingProductId: pid };
      }
      const { data: scores, error: scoreErr } = await this.client
        .from('truth_scores')
        .select('*')
        .eq('product_id', pid)
        .order('calculated_at', { ascending: false })
        .limit(1);
      assertNoDbError('truth_scores', 'select_compare', scoreErr);
      const truthScore = ((scores ?? [])[0] as TruthScoreRow | undefined) ?? null;

      let aspects: ProductAspectSummaryRow[] = [];
      let weaknesses: ProductInsightRow[] = [];
      let strengths: ProductInsightRow[] = [];
      if (truthScore) {
        const [aspRes, insightRes] = await Promise.all([
          this.client
            .from('product_aspect_summaries')
            .select('*')
            .eq('product_id', pid)
            .eq('analysis_job_id', truthScore.analysis_job_id),
          this.client
            .from('product_insights')
            .select('*')
            .eq('product_id', pid)
            .eq('analysis_job_id', truthScore.analysis_job_id)
            .in('insight_type', ['WEAKNESS', 'STRENGTH']),
        ]);
        assertNoDbError('product_aspect_summaries', 'select_compare', aspRes.error);
        assertNoDbError('product_insights', 'select_compare', insightRes.error);
        aspects = (aspRes.data ?? []) as ProductAspectSummaryRow[];
        const insights = (insightRes.data ?? []) as ProductInsightRow[];
        weaknesses = insights.filter((insight) => insight.insight_type === 'WEAKNESS');
        strengths = insights.filter((insight) => insight.insight_type === 'STRENGTH');
      }

      entries.push({
        product: found.product,
        listings: found.listings,
        truthScore,
        aspects,
        weaknesses,
        strengths,
      });
    }

    return { missingProductId: null, entries };
  }

  async createComparison(
    row: Omit<ProductComparisonRow, 'id' | 'created_at'>,
  ): Promise<ProductComparisonRow> {
    const { data, error } = await this.client
      .from('product_comparisons')
      .insert({
        id: randomUUID(),
        ...row,
        created_at: new Date().toISOString(),
      })
      .select('*')
      .single();
    assertNoDbError('product_comparisons', 'insert', error);
    return data as ProductComparisonRow;
  }

  async listComparisonsForUser(userId: string): Promise<ProductComparisonRow[]> {
    const { data, error } = await this.client
      .from('product_comparisons')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    assertNoDbError('product_comparisons', 'list_by_user', error);
    return (data ?? []) as ProductComparisonRow[];
  }

  async getComparisonById(id: string): Promise<ProductComparisonRow | null> {
    const { data, error } = await this.client
      .from('product_comparisons')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    assertNoDbError('product_comparisons', 'select_by_id', error);
    return (data as ProductComparisonRow | null) ?? null;
  }

  async deleteComparison(id: string): Promise<void> {
    const { error } = await this.client.from('product_comparisons').delete().eq('id', id);
    assertNoDbError('product_comparisons', 'delete', error);
  }
}

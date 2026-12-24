import type {
  ReviewAnalysisRow,
  ReviewAspectRow,
  ReviewQualityCheckRow,
  ReviewRow,
} from '@producttruth/database-types';
import type {
  EnrichedReviewItem,
  ProductReviewsPage,
  ProductReviewsQuery,
} from './domain-repositories.interfaces';

export function buildReviewTimeline(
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

export function buildEnrichedReviewItems(params: {
  reviews: ReviewRow[];
  qualityChecks: ReviewQualityCheckRow[];
  analyses: ReviewAnalysisRow[];
  aspects: ReviewAspectRow[];
}): EnrichedReviewItem[] {
  const qualityByReview = new Map<string, ReviewQualityCheckRow>();
  for (const q of params.qualityChecks) {
    const existing = qualityByReview.get(q.review_id);
    if (!existing || (q.created_at ?? '') > (existing.created_at ?? '')) {
      qualityByReview.set(q.review_id, q);
    }
  }
  const analysisByReview = new Map<string, ReviewAnalysisRow>();
  for (const a of params.analyses) {
    const existing = analysisByReview.get(a.review_id);
    if (!existing || (a.analyzed_at ?? '') > (existing.analyzed_at ?? '')) {
      analysisByReview.set(a.review_id, a);
    }
  }
  const aspectsByReview = new Map<string, ReviewAspectRow[]>();
  for (const ra of params.aspects) {
    const list = aspectsByReview.get(ra.review_id) ?? [];
    list.push(ra);
    aspectsByReview.set(ra.review_id, list);
  }

  return params.reviews.map((r) => {
    const qualityCheck = qualityByReview.get(r.id);
    const analysis = analysisByReview.get(r.id);
    const reviewAspects = (aspectsByReview.get(r.id) ?? []).filter(
      (a) => !analysis || a.review_analysis_id === analysis.id,
    );
    return {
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
      classification: {
        qualityClassification: qualityCheck?.classification ?? 'UNCERTAIN',
        qualityScore: qualityCheck?.quality_score ?? null,
        qualityReasons: qualityCheck?.reason_codes ?? [],
        sentimentLabel: analysis?.sentiment_label ?? 'UNCERTAIN',
        sentimentConfidence: analysis?.confidence ?? null,
        providerId: analysis?.provider_id ?? null,
        model: analysis?.model ?? null,
        aspects: reviewAspects.map((a) => ({
          aspect: a.normalized_aspect,
          sentiment: a.sentiment_label,
          evidenceSnippet: a.evidence_snippet,
          confidence: a.confidence,
        })),
      },
    };
  });
}

export function filterAndPaginateEnrichedReviews(
  items: EnrichedReviewItem[],
  query: ProductReviewsQuery,
): ProductReviewsPage {
  let enriched = [...items];

  if (query.search) {
    const q = query.search.toLowerCase();
    enriched = enriched.filter(
      (item) =>
        (item.source.title ?? '').toLowerCase().includes(q) ||
        (item.source.text ?? '').toLowerCase().includes(q),
    );
  }

  if (query.rating) {
    const num = Number.parseFloat(query.rating);
    if (!Number.isNaN(num)) {
      enriched = enriched.filter((item) => item.source.rating === num);
    }
  }

  if (query.sentiment) {
    enriched = enriched.filter(
      (item) => item.classification.sentimentLabel === query.sentiment!.toUpperCase(),
    );
  }

  if (query.aspect) {
    enriched = enriched.filter((item) =>
      item.classification.aspects.some((a) => a.aspect === query.aspect!.toLowerCase()),
    );
  }

  if (query.quality) {
    enriched = enriched.filter(
      (item) => item.classification.qualityClassification === query.quality!.toUpperCase(),
    );
  }

  if (query.verifiedOnly === 'true') {
    enriched = enriched.filter((item) => item.source.verifiedPurchase === true);
  }

  const sort = query.sort ?? 'date_desc';
  if (sort === 'rating_desc') {
    enriched.sort((a, b) => (b.source.rating ?? 0) - (a.source.rating ?? 0));
  } else if (sort === 'rating_asc') {
    enriched.sort((a, b) => (a.source.rating ?? 0) - (b.source.rating ?? 0));
  } else if (sort === 'helpful_desc') {
    enriched.sort((a, b) => (b.source.helpfulVotes ?? 0) - (a.source.helpfulVotes ?? 0));
  } else {
    enriched.sort((a, b) => (b.source.reviewDate ?? '').localeCompare(a.source.reviewDate ?? ''));
  }

  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
  const total = enriched.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const paged = enriched.slice((page - 1) * pageSize, page * pageSize);

  return { items: paged, total, page, pageSize, totalPages };
}

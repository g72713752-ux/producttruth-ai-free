import { Injectable } from '@nestjs/common';
import { SUPPORTED_MARKETPLACES, type Marketplace } from '@producttruth/shared-contracts';
import { DataStoreService } from '../common/data-store.service';
import {
  MAX_EVIDENCE_REVIEWS,
  type EvidenceConnector,
  type EvidenceCoverage,
  type EvidenceReviewRecord,
  type EvidenceSourceAvailability,
} from './evidence.types';

const SOURCE_CATALOG: EvidenceSourceAvailability[] = [
  { id: 'amazon', label: 'Amazon', status: 'available', implemented: true, reviewsAvailable: 0 },
  {
    id: 'flipkart',
    label: 'Flipkart',
    status: 'available',
    implemented: true,
    reviewsAvailable: 0,
  },
  { id: 'reddit', label: 'Reddit', status: 'planned', implemented: false, reviewsAvailable: 0 },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    status: 'planned',
    implemented: false,
    reviewsAvailable: 0,
  },
];

const STOP_WORDS = new Set([
  'about',
  'after',
  'also',
  'and',
  'are',
  'been',
  'does',
  'have',
  'how',
  'into',
  'it',
  'is',
  'its',
  'just',
  'like',
  'more',
  'much',
  'only',
  'or',
  'that',
  'the',
  'their',
  'them',
  'there',
  'this',
  'what',
  'when',
  'where',
  'which',
  'with',
  'would',
  'your',
]);

export function extractResearchKeywords(question: string): string[] {
  const words =
    question
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((word) => word.length >= 2 && !STOP_WORDS.has(word)) ?? [];
  return Array.from(new Set(words)).slice(0, 12);
}

function isClassified(review: EvidenceReviewRecord): boolean {
  return review.qualityClassification !== undefined && review.qualityClassification !== null;
}

/**
 * Keep evidence aligned with the scoring cohort: when quality checks are
 * available, only QUALIFIED reviews (the same records used by the Truth Score)
 * are eligible for grounding/citations. Unclassified legacy/mock rows remain
 * compatible.
 */
function scoringAlignedReviews(reviews: EvidenceReviewRecord[]): EvidenceReviewRecord[] {
  const classified = reviews.filter(isClassified);
  if (classified.length === 0) return reviews;
  return classified.filter((review) => review.qualityClassification === 'QUALIFIED');
}

function substantiveScore(review: EvidenceReviewRecord): number {
  const quality = Number.isFinite(review.qualityScore) ? (review.qualityScore as number) : 0;
  const textDetail = Math.min(30, Math.floor((review.snippet?.length ?? 0) / 40));
  return review.overlap * 100 + quality + textDetail;
}

class MarketplaceReviewConnector implements EvidenceConnector {
  constructor(
    readonly sourceId: Marketplace,
    private readonly store: DataStoreService,
  ) {}

  retrieve(params: { productIds: string[]; keywords: string[] }) {
    return this.store.repositories.assistant.searchReviews(
      params.productIds,
      params.keywords,
      this.sourceId,
    );
  }
}

@Injectable()
export class EvidenceService {
  private readonly connectors: EvidenceConnector[];

  constructor(private readonly store: DataStoreService) {
    this.connectors = SUPPORTED_MARKETPLACES.map(
      (sourceId) => new MarketplaceReviewConnector(sourceId, store),
    );
  }

  async listSources(userId: string): Promise<EvidenceSourceAvailability[]> {
    const products = await this.store.repositories.products.listProducts(userId);
    const { jobs } = await this.store.repositories.dataLab.listUserHistory(userId);
    const productIds = products
      .filter(
        (p) => p.isSaved || p.listings.some((l) => jobs.some((j) => j.product_listing_id === l.id)),
      )
      .map((p) => p.id);
    const reviewCounts = await Promise.all(
      SUPPORTED_MARKETPLACES.map((sourceId) =>
        this.store.repositories.assistant.countReviewsForSource(productIds, sourceId),
      ),
    );
    const coverage = new Map(
      SUPPORTED_MARKETPLACES.map((sourceId, index) => [sourceId, reviewCounts[index] ?? 0]),
    );

    return SOURCE_CATALOG.map((source) => ({
      ...source,
      reviewsAvailable:
        source.id === 'amazon' || source.id === 'flipkart' ? (coverage.get(source.id) ?? 0) : 0,
    }));
  }

  async retrieve(params: {
    productIds: string[];
    question: string;
    sourceIds?: Marketplace[];
    broad?: boolean;
    limit?: number;
  }) {
    const keywords = params.broad ? [''] : extractResearchKeywords(params.question);
    const selected = params.sourceIds?.length
      ? new Set(params.sourceIds)
      : new Set(SUPPORTED_MARKETPLACES);
    const sourceSelection: 'automatic' | 'selected' = params.sourceIds?.length
      ? 'selected'
      : 'automatic';
    const connectors = this.connectors.filter((connector) => selected.has(connector.sourceId));

    const [reviewGroups, grounding] = await Promise.all([
      Promise.all(
        connectors.map((connector) =>
          connector.retrieve({ productIds: params.productIds, keywords }),
        ),
      ),
      this.store.repositories.assistant.getGroundingContext(params.productIds),
    ]);

    const limit = Math.max(1, Math.min(MAX_EVIDENCE_REVIEWS, Math.floor(params.limit ?? 8)));
    const rankedReviewGroups = reviewGroups.map((reviews) =>
      scoringAlignedReviews(reviews).sort((a, b) => substantiveScore(b) - substantiveScore(a)),
    );
    const candidateReviews: EvidenceReviewRecord[] = [];
    for (let rank = 0; candidateReviews.length < limit; rank++) {
      let foundAtRank = false;
      for (const group of rankedReviewGroups) {
        const review = group[rank];
        if (review) {
          candidateReviews.push({ ...review, snippet: review.snippet.slice(0, 800) });
          foundAtRank = true;
          if (candidateReviews.length >= limit) break;
        }
      }
      if (!foundAtRank) break;
    }

    const productRepo = this.store.repositories.products;
    const reports = productRepo
      ? (
          await Promise.all(
            params.productIds.map((productId) =>
              productRepo.getProductReport(productId).catch(() => null),
            ),
          )
        ).filter((report): report is NonNullable<typeof report> => Boolean(report))
      : [];
    const reviewVolume: EvidenceCoverage[] = reports.map((report) => {
      const evidenceSampleSize = candidateReviews.filter(
        (review) => review.productId === report.product.id,
      ).length;
      return {
        productId: report.product.id,
        productName: report.product.name,
        collected: report.reviewVolume.collected,
        stored: report.reviewVolume.totalStored,
        qualified: report.reviewVolume.qualified,
        rejected: report.reviewVolume.rejected,
        evidenceSampleSize,
        evidenceSelection:
          evidenceSampleSize >= report.reviewVolume.qualified
            ? 'all_qualified'
            : 'substantive_qualified_sample',
      };
    });

    return {
      candidateReviews: candidateReviews.sort((a, b) => substantiveScore(b) - substantiveScore(a)),
      sourceIds: connectors.map((connector) => connector.sourceId),
      sourceSelection,
      aspectStats: grounding.aspectStats,
      truthScores: grounding.truthScores,
      reviewVolume,
    };
  }
}

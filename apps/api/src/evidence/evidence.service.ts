import { Injectable } from '@nestjs/common';
import { SUPPORTED_MARKETPLACES, type Marketplace } from '@producttruth/shared-contracts';
import { DataStoreService } from '../common/data-store.service';
import type { EvidenceConnector, EvidenceSourceAvailability } from './evidence.types';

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

    const rankedReviewGroups = reviewGroups.map((reviews) =>
      [...reviews].sort((a, b) => b.overlap - a.overlap),
    );
    const candidateReviews = [];
    for (let rank = 0; candidateReviews.length < (params.limit ?? 8); rank++) {
      let foundAtRank = false;
      for (const group of rankedReviewGroups) {
        const review = group[rank];
        if (review) {
          candidateReviews.push(review);
          foundAtRank = true;
        }
      }
      if (!foundAtRank) break;
    }

    return {
      candidateReviews: candidateReviews.sort((a, b) => b.overlap - a.overlap),
      sourceIds: connectors.map((connector) => connector.sourceId),
      sourceSelection,
      aspectStats: params.sourceIds?.length === 1 ? [] : grounding.aspectStats,
      truthScores: params.sourceIds?.length === 1 ? [] : grounding.truthScores,
    };
  }
}

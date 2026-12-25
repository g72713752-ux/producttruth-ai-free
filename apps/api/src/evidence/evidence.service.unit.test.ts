import { describe, expect, it } from 'vitest';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { DataStoreService } from '../common/data-store.service';
import type { EvidenceReviewRecord } from './evidence.types';
import { EvidenceService, extractResearchKeywords } from './evidence.service';

describe('extractResearchKeywords', () => {
  it('keeps meaningful opinion words and removes common question filler', () => {
    expect(extractResearchKeywords('Is it good?')).toEqual(['good']);
  });

  it('limits keyword count and does not create terms from punctuation', () => {
    expect(extractResearchKeywords('?!')).toEqual([]);
    expect(
      extractResearchKeywords(
        'battery display camera comfort durability reliability performance software value design sound fit',
      ),
    ).toHaveLength(12);
  });
});

describe('EvidenceService', () => {
  it('keeps evidence from each selected source available for cross-source comparison', async () => {
    const makeReviews = (sourceId: Marketplace) =>
      Array.from({ length: 8 }, (_, index): EvidenceReviewRecord => ({
        reviewId: `${sourceId}-${index}`,
        sourceId,
        productId: 'product-1',
        productName: 'Sample product',
        rating: 5,
        reviewDate: null,
        snippet: `${sourceId} evidence ${index}`,
        overlap: 8 - index,
        isSample: false,
        verifiedPurchase: null,
        sourceUrl: null,
        qualityClassification: 'QUALIFIED',
        qualityScore: 80,
      }));
    const truthScore = {
      id: 'score-1',
      product_id: 'product-1',
      truth_score: 72,
      confidence_score: 68,
      qualified_review_count: 16,
    };
    const aspectStats = [
      {
        id: 'aspect-1',
        product_id: 'product-1',
        aspect_name: 'battery',
        aspect_score: 80,
      },
    ];
    const store = {
      repositories: {
        assistant: {
          searchReviews: async (
            _productIds: string[],
            _keywords: string[],
            sourceId: Marketplace,
          ) => makeReviews(sourceId),
          getGroundingContext: async () => ({
            aspectStats,
            truthScores: [truthScore],
          }),
        },
        products: {
          getProductReport: async () => ({
            product: { id: 'product-1', name: 'Sample product' },
            reviewVolume: { totalStored: 16, collected: 18, qualified: 16, rejected: 2 },
          }),
        },
      },
    } as unknown as DataStoreService;
    const evidence = new EvidenceService(store);

    const automatic = await evidence.retrieve({
      productIds: ['product-1'],
      question: 'battery life',
    });
    expect(automatic.candidateReviews).toHaveLength(8);
    expect(
      automatic.candidateReviews.filter((review) => review.sourceId === 'amazon'),
    ).toHaveLength(4);
    expect(
      automatic.candidateReviews.filter((review) => review.sourceId === 'flipkart'),
    ).toHaveLength(4);
    expect(automatic).toMatchObject({
      sourceIds: ['amazon', 'flipkart'],
      sourceSelection: 'automatic',
      truthScores: [truthScore],
      aspectStats,
    });
    expect(automatic.reviewVolume[0]).toMatchObject({
      qualified: 16,
      evidenceSampleSize: 8,
      evidenceSelection: 'substantive_qualified_sample',
    });

    const selected = await evidence.retrieve({
      productIds: ['product-1'],
      question: 'battery life',
      sourceIds: ['amazon'],
    });
    expect(selected.candidateReviews.every((review) => review.sourceId === 'amazon')).toBe(true);
    expect(selected).toMatchObject({
      sourceIds: ['amazon'],
      sourceSelection: 'selected',
      truthScores: [truthScore],
      aspectStats,
    });
  });

  it('uses the qualified scoring cohort when quality checks are present', async () => {
    const base: EvidenceReviewRecord = {
      reviewId: 'qualified-1',
      sourceId: 'amazon',
      productId: 'product-1',
      productName: 'Sample product',
      rating: 4,
      reviewDate: null,
      snippet: 'Detailed qualified review about battery life and build quality.',
      overlap: 1,
      isSample: false,
      verifiedPurchase: true,
      sourceUrl: null,
      qualityClassification: 'QUALIFIED',
      qualityScore: 88,
    };
    const store = {
      repositories: {
        assistant: {
          searchReviews: async (): Promise<EvidenceReviewRecord[]> => [
            base,
            {
              ...base,
              reviewId: 'low-info-1',
              snippet: 'Nice',
              qualityClassification: 'LOW_INFORMATION',
              qualityScore: 45,
            },
          ],
          getGroundingContext: async () => ({ aspectStats: [], truthScores: [] }),
        },
        products: { getProductReport: async () => null },
      },
    } as unknown as DataStoreService;
    const evidence = new EvidenceService(store);
    const selected = await evidence.retrieve({
      productIds: ['product-1'],
      question: 'battery life',
      sourceIds: ['amazon'],
      limit: 10,
    });
    expect(selected.candidateReviews.map((review) => review.reviewId)).toEqual(['qualified-1']);
  });
});

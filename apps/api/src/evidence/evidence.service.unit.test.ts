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
      }));
    const store = {
      repositories: {
        assistant: {
          searchReviews: async (
            _productIds: string[],
            _keywords: string[],
            sourceId: Marketplace,
          ) => makeReviews(sourceId),
          getGroundingContext: async () => ({ aspectStats: [], truthScores: [] }),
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
    });
  });
});

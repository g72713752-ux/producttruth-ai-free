import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createReviewNormalizer } from './normalizers.js';
import { ReviewQualityEngine } from '../quality/quality-engine.js';

const FIXTURES_DIR = resolve(process.cwd(), 'fixtures');

describe('ReviewNormalizer & ReviewQualityEngine', () => {
  it('normalizes valid Amazon fixture records with provenance', () => {
    const raw = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, 'amazon/sony-wh1000xm5-sample.json'), 'utf8'),
    ) as { reviews: Record<string, unknown>[] };
    const normalizer = createReviewNormalizer('amazon');

    const outcomes = raw.reviews.map((r) =>
      normalizer.normalize(r, {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/sample-amazon.json',
      }),
    );

    expect(outcomes.every((o) => o.accepted)).toBe(true);
    expect(outcomes[0]?.review?.rawPayloadReference).toBe('raw-datasets/sample-amazon.json');
  });

  it('rejects invalid records with explicit reason codes', () => {
    const raw = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, 'invalid/malformed-reviews.json'), 'utf8'),
    ) as { reviews: Record<string, unknown>[] };
    const normalizer = createReviewNormalizer('flipkart');

    const outcomes = raw.reviews.map((r) =>
      normalizer.normalize(r, {
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'MOBGTAGPTB3VS24W',
        rawPayloadReference: 'raw-datasets/invalid.json',
      }),
    );

    expect(outcomes.every((o) => !o.accepted)).toBe(true);
    expect(outcomes[0]?.reasonCodes).toContain('INVALID_RATING_BOUNDS');
    expect(outcomes[1]?.reasonCodes).toContain('INVALID_RATING_BOUNDS');
    expect(outcomes[2]?.reasonCodes).toContain('MISSING_CONTENT');
    expect(outcomes[3]?.reasonCodes).toContain('INVALID_DATE');
  });

  it('maps Flipkart Actor clone fields, dates, helpful votes, variant, and source URL', () => {
    const normalizer = createReviewNormalizer('flipkart');
    const outcome = normalizer.normalize(
      {
        product_name: 'ADIDAS Ampligy M Running Shoes For Men',
        product_id: 'SHOG9XNXUQQBHDEZ',
        page_product_id: 'PID1234567890',
        listing_id: 'LSTPID1234567890',
        review_id: 'fk-review-1',
        rating: 5,
        title: 'Super!',
        review_text: 'Very good condition and original product.\nI am happy.',
        date: 'Apr, 2023',
        verified_purchase: true,
        helpful_count: 92,
        product_variant: 'Color: White, Size: 9',
        product_attributes: { Color: 'White', Size: '9' },
        review_url: 'https://www.flipkart.com/reviews/SHOG9XNXUQQBHDEZ:33?reviewId=fk-review-1',
        url: 'https://www.flipkart.com/reviews/SHOG9XNXUQQBHDEZ:33?reviewId=fk-review-1',
      },
      {
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'PID1234567890',
        rawPayloadReference: 'raw-datasets/fk.json#1',
        scrapedAt: '2026-12-24T10:00:00.000Z',
      },
    );

    expect(outcome.accepted).toBe(true);
    expect(outcome.review).toMatchObject({
      reviewId: 'fk-review-1',
      rating: 5,
      ratingScale: 5,
      title: 'Super!',
      text: 'Very good condition and original product.\nI am happy.',
      reviewDate: '2023-04-01T00:00:00.000Z',
      verifiedPurchase: true,
      helpfulVotes: 92,
      variant: 'Color: White, Size: 9',
      sourceUrl: 'https://www.flipkart.com/reviews/SHOG9XNXUQQBHDEZ:33?reviewId=fk-review-1',
    });

    const relative = normalizer.normalize(
      {
        review_id: 'fk-review-2',
        rating: 4,
        title: 'Recent review',
        review_text: 'Works as expected.',
        date: '3 months ago',
        product_id: 'PID1234567890',
      },
      {
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'PID1234567890',
        rawPayloadReference: 'raw-datasets/fk.json#1',
        scrapedAt: '2026-12-24T00:00:00.000Z',
      },
    );
    expect(relative.accepted).toBe(true);
    expect(relative.review?.reviewDate).toBe('2026-09-25T00:00:00.000Z');
    expect(relative.review?.variant).toBeUndefined();
  });

  it('maps Amazon Actor clone fields including helpful-vote strings and variants', () => {
    const normalizer = createReviewNormalizer('amazon');
    const baseRaw = {
      productAsin: 'B09XS7JWHH',
      productOriginalAsin: 'B09XS7JWHH',
      ratingScore: 4,
      reviewTitle: 'Great sound',
      reviewDescription: 'Clear audio and comfortable earcups.',
      date: '2025-02-03T00:00:00.000Z',
      country: 'India',
      countryCode: 'IN',
      isVerified: true,
      isAmazonVine: false,
      reviewId: 'R-AMZ-1',
      reviewUrl: 'https://www.amazon.in/gp/customer-reviews/R-AMZ-1',
      reviewReaction: '42 people found this helpful',
      variant: null,
      variantAttributes: [
        { key: 'Color', value: 'Black' },
        { key: 'Style', value: 'Standard' },
      ],
    };
    const outcome = normalizer.normalize(baseRaw, {
      marketplace: 'amazon',
      countryCode: 'IN',
      productExternalId: 'B09XS7JWHH',
      rawPayloadReference: 'raw-datasets/amz.json#1',
    });

    expect(outcome.accepted).toBe(true);
    expect(outcome.review).toMatchObject({
      reviewId: 'R-AMZ-1',
      rating: 4,
      title: 'Great sound',
      text: 'Clear audio and comfortable earcups.',
      reviewDate: '2025-02-03T00:00:00.000Z',
      verifiedPurchase: true,
      helpfulVotes: 42,
      variant: 'Color: Black, Style: Standard',
      sourceUrl: 'https://www.amazon.in/gp/customer-reviews/R-AMZ-1',
    });

    const onePerson = normalizer.normalize(
      { ...baseRaw, reviewId: 'R-AMZ-2', reviewReaction: 'One person found this helpful' },
      {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/amz.json#1',
      },
    );
    expect(onePerson.review?.helpfulVotes).toBe(1);

    const noVotes = normalizer.normalize(
      { ...baseRaw, reviewId: 'R-AMZ-3', reviewReaction: 'No people found this helpful' },
      {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/amz.json#1',
      },
    );
    expect(noVotes.review?.helpfulVotes).toBe(0);
  });

  it('rejects actor error items and identity mismatches without synthesizing reviews', () => {
    const amazon = createReviewNormalizer('amazon');
    const errorItem = amazon.normalize(
      {
        error: 'no_results_found',
        errorDescription: 'Amazon hides customer reviews from logged-out sessions (sign-in gate).',
        input: 'https://www.amazon.in/dp/B09XS7JWHH',
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
      },
      {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/amz-error.json#1',
      },
    );
    expect(errorItem.accepted).toBe(false);
    expect(errorItem.review).toBeUndefined();
    expect(errorItem.reasonCodes).toContain('MALFORMED_RECORD');
    expect(errorItem.reasonCodes).toContain('MISSING_CONTENT');

    const mismatch = amazon.normalize(
      {
        productAsin: 'B0DIFFERENT',
        productOriginalAsin: 'B0DIFFERENT',
        reviewId: 'R-MISMATCH',
        ratingScore: 5,
        reviewTitle: 'Wrong product',
        reviewDescription: 'This record belongs to another product.',
        date: '2025-02-03T00:00:00.000Z',
      },
      {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/amz.json#1',
      },
    );
    expect(mismatch.accepted).toBe(false);
    expect(mismatch.reasonCodes).toContain('IDENTITY_MISMATCH');

    const flipkart = createReviewNormalizer('flipkart');
    const fkMismatch = flipkart.normalize(
      {
        product_id: 'OTHERPID',
        page_product_id: 'OTHERPID',
        review_id: 'fk-mismatch',
        rating: 4,
        title: 'Wrong product',
        review_text: 'This record belongs to another product.',
        date: 'Apr, 2023',
      },
      {
        marketplace: 'flipkart',
        countryCode: 'IN',
        productExternalId: 'PID1234567890',
        rawPayloadReference: 'raw-datasets/fk.json#1',
      },
    );
    expect(fkMismatch.accepted).toBe(false);
    expect(fkMismatch.reasonCodes).toContain('IDENTITY_MISMATCH');
  });

  it('detects duplicates and suspicious patterns in ReviewQualityEngine', () => {
    const dupRaw = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, 'duplicate/duplicate-reviews.json'), 'utf8'),
    ) as { reviews: Record<string, unknown>[] };
    const susRaw = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, 'suspicious/suspicious-reviews.json'), 'utf8'),
    ) as { reviews: Record<string, unknown>[] };

    const normalizer = createReviewNormalizer('amazon');
    const normalized = [...dupRaw.reviews, ...susRaw.reviews].map((r, idx) => {
      const outcome = normalizer.normalize(r, {
        marketplace: 'amazon',
        countryCode: 'IN',
        productExternalId: 'B09XS7JWHH',
        rawPayloadReference: 'raw-datasets/test.json',
      });
      return {
        id: `rev-${idx}`,
        contentHash: outcome.contentHash!,
        review: outcome.review!,
      };
    });

    const engine = new ReviewQualityEngine();
    const assessments = engine.assessBatch(normalized);

    expect(assessments.get('rev-1')?.classification).toBe('DUPLICATE');
    expect(assessments.get('rev-2')?.classification).toBe('DUPLICATE');
    expect(assessments.get('rev-3')?.classification).toBe('SUSPICIOUS_PATTERN');
    expect(assessments.get('rev-6')?.reasonCodes).toContain('RATING_TEXT_CONTRADICTION');
  });
});

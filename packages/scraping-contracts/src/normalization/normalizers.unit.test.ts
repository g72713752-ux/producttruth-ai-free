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

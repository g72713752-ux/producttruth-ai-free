import { describe, expect, it } from 'vitest';
import {
  calculateTruthScore,
  computeReviewEvidenceWeight,
  TRUTH_SCORE_VERSION,
  TRUTH_SCORE_WEIGHTS,
  type ScoringReviewInput,
} from './calculator.js';

function makeReview(idx: number, overrides: Partial<ScoringReviewInput> = {}): ScoringReviewInput {
  return {
    reviewId: `rev-${idx}`,
    rating: 5,
    ratingScale: 5,
    reviewDate: '2026-11-20T00:00:00.000Z',
    hasText: true,
    hasProvenance: true,
    qualityClassification: 'QUALIFIED',
    qualityScore: 85,
    sentiment: {
      label: 'POSITIVE',
      positiveProb: 0.9,
      neutralProb: 0.08,
      negativeProb: 0.02,
      valid: true,
    },
    ...overrides,
  };
}

describe('calculateTruthScore', () => {
  it('verifies weight sum equals 1.00', () => {
    const sum = Object.values(TRUTH_SCORE_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it('returns INELIGIBLE and null truthScore when qualified reviews < 10', () => {
    const reviews = Array.from({ length: 9 }, (_, i) => makeReview(i));
    const result = calculateTruthScore({
      reviews,
      aspects: [],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });

    expect(result.scoreVersion).toBe(TRUTH_SCORE_VERSION);
    expect(result.eligibility).toBe('INELIGIBLE');
    expect(result.warningLevel).toBe('INSUFFICIENT_EVIDENCE');
    expect(result.truthScore).toBeNull();
  });

  it('returns PRELIMINARY and low-volume warning for 10-19 qualified reviews', () => {
    const reviews = Array.from({ length: 12 }, (_, i) => makeReview(i));
    const result = calculateTruthScore({
      reviews,
      aspects: [
        {
          aspectName: 'battery',
          positiveCount: 8,
          negativeCount: 1,
          neutralCount: 1,
          mixedCount: 0,
          totalMentions: 10,
        },
      ],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });

    expect(result.eligibility).toBe('PRELIMINARY');
    expect(result.warningLevel).toBe('LOW_VOLUME');
    expect(result.truthScore).not.toBeNull();
    expect(result.truthScore).toBeGreaterThan(70);
    expect(result.truthScore).toBeLessThanOrEqual(100);
  });

  it('produces a low truth score for consistently negative reviews (consistency != positivity)', () => {
    const reviews = Array.from({ length: 25 }, (_, i) =>
      makeReview(i, {
        rating: 1,
        sentiment: {
          label: 'NEGATIVE',
          positiveProb: 0.02,
          neutralProb: 0.05,
          negativeProb: 0.93,
          valid: true,
        },
      }),
    );

    const result = calculateTruthScore({
      reviews,
      aspects: [
        {
          aspectName: 'durability',
          positiveCount: 0,
          negativeCount: 20,
          neutralCount: 0,
          mixedCount: 0,
          totalMentions: 20,
        },
      ],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });

    expect(result.eligibility).toBe('ELIGIBLE');
    expect(result.components.experienceConsistency).toBeGreaterThan(95);
    expect(result.components.customerExperience).toBeLessThan(30);
    expect(result.truthScore).toBeLessThan(40);
  });

  it('marks recentExperience unavailable when < 5 recent reviews exist and renormalizes weights', () => {
    const reviews = Array.from({ length: 20 }, (_, i) =>
      makeReview(i, {
        reviewDate: '2025-01-01T00:00:00.000Z',
      }),
    );

    const result = calculateTruthScore({
      reviews,
      aspects: [],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });

    expect(result.components.recentExperience).toBeNull();
    expect(result.components.aspectSatisfaction).toBeNull();
    expect(result.availableComponents).not.toContain('recentExperience');
    expect(result.availableComponents).not.toContain('aspectSatisfaction');
    expect(result.truthScore).not.toBeNull();
  });

  it('weights detailed, aspect-rich reviews more than generic short bursts', () => {
    expect(computeReviewEvidenceWeight({ hasText: true, textWordCount: 3 })).toBeLessThan(
      computeReviewEvidenceWeight({
        hasText: true,
        textWordCount: 35,
        aspectMentionCount: 2,
      }),
    );

    const reviews: ScoringReviewInput[] = [
      ...Array.from({ length: 15 }, (_, i) =>
        makeReview(i, {
          rating: 5,
          textWordCount: 3,
          aspectMentionCount: 0,
          sentiment: {
            label: 'POSITIVE',
            positiveProb: 0.95,
            neutralProb: 0.03,
            negativeProb: 0.02,
            valid: true,
          },
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeReview(100 + i, {
          rating: 1,
          textWordCount: 35,
          aspectMentionCount: 2,
          sentiment: {
            label: 'NEGATIVE',
            positiveProb: 0.02,
            neutralProb: 0.03,
            negativeProb: 0.95,
            valid: true,
          },
        }),
      ),
    ];
    const weighted = calculateTruthScore({
      reviews,
      aspects: [],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });
    const unweighted = calculateTruthScore({
      reviews: reviews.map((review) => ({
        ...review,
        textWordCount: undefined,
        aspectMentionCount: undefined,
      })),
      aspects: [],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    });
    expect(weighted.components.customerExperience).not.toBeNull();
    expect(unweighted.components.customerExperience).not.toBeNull();
    expect(weighted.components.customerExperience!).toBeLessThan(
      unweighted.components.customerExperience! - 10,
    );
  });

  it('is strictly deterministic across identical inputs', () => {
    const reviews = Array.from({ length: 22 }, (_, i) => makeReview(i));
    const input = {
      reviews,
      aspects: [
        {
          aspectName: 'audio',
          positiveCount: 14,
          negativeCount: 2,
          neutralCount: 2,
          mixedCount: 0,
          totalMentions: 18,
        },
      ],
      referenceDateIso: '2026-12-01T00:00:00.000Z',
    };

    const first = calculateTruthScore(input);
    const second = calculateTruthScore(input);
    expect(first).toEqual(second);
  });
});

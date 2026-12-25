import type { ReviewQualityClassification, SentimentLabel } from '@producttruth/shared-contracts';

export const TRUTH_SCORE_VERSION = 'v1.0.0' as const;

export const TRUTH_SCORE_WEIGHTS = {
  customerExperience: 0.35,
  aspectSatisfaction: 0.25,
  experienceConsistency: 0.15,
  recentExperience: 0.15,
  reviewEvidenceQuality: 0.1,
} as const;

export type EligibilityStatus = 'INELIGIBLE' | 'PRELIMINARY' | 'ELIGIBLE';

export interface ScoringReviewInput {
  reviewId: string;
  rating: number | null;
  ratingScale: number | null;
  reviewDate: string | null;
  hasText: boolean;
  hasProvenance: boolean;
  qualityClassification: ReviewQualityClassification;
  qualityScore: number; // 0..100
  /** Word count of title + review body; used to down-weight generic short bursts. */
  textWordCount?: number;
  /** Number of aspect mentions extracted from this review. */
  aspectMentionCount?: number;
  sentiment?: {
    label: SentimentLabel;
    positiveProb: number;
    neutralProb: number;
    negativeProb: number;
    valid: boolean;
  };
}

export interface ScoringAspectInput {
  aspectName: string;
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
  mixedCount: number;
  totalMentions: number;
}

export interface TruthScoreInput {
  reviews: ScoringReviewInput[];
  aspects: ScoringAspectInput[];
  referenceDateIso: string;
  recentWindowDays?: number;
}

export interface TruthScoreComponents {
  customerExperience: number | null;
  aspectSatisfaction: number | null;
  experienceConsistency: number | null;
  recentExperience: number | null;
  reviewEvidenceQuality: number | null;
}

export interface TruthScoreResult {
  scoreVersion: string;
  truthScore: number | null;
  confidenceScore: number;
  eligibility: EligibilityStatus;
  warningLevel: 'NONE' | 'LOW_VOLUME' | 'INSUFFICIENT_EVIDENCE';
  components: TruthScoreComponents;
  availableComponents: string[];
  effectiveWeights: Record<string, number>;
  qualifiedReviewCount: number;
  recentReviewCount: number;
  recentWindowDays: number;
  calculatedAt: string;
}

function clamp(min: number, max: number, value: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeReviewExperienceScore(review: ScoringReviewInput): number | null {
  const hasRating =
    review.rating !== null &&
    review.ratingScale !== null &&
    review.ratingScale > 0 &&
    review.rating >= 0;

  const starScore = hasRating
    ? clamp(0, 100, ((review.rating as number) / (review.ratingScale as number)) * 100)
    : null;

  const hasSentiment = review.sentiment?.valid === true;
  const textSentimentScore = hasSentiment
    ? clamp(
        0,
        100,
        (review.sentiment?.positiveProb ?? 0) * 100 + (review.sentiment?.neutralProb ?? 0) * 50,
      )
    : null;

  if (starScore !== null && textSentimentScore !== null) {
    return 0.6 * starScore + 0.4 * textSentimentScore;
  }
  if (starScore !== null) {
    return starScore;
  }
  if (textSentimentScore !== null) {
    return textSentimentScore;
  }
  return null;
}

interface WeightedValue {
  value: number;
  weight: number;
}

/**
 * Detailed, aspect-rich reviews carry more evidentiary weight than short
 * generic bursts such as "Super! Valo" or "Nice good product". The weight is
 * deterministic and does not depend on model output.
 */
export function computeReviewEvidenceWeight(
  review: Pick<ScoringReviewInput, 'hasText' | 'textWordCount' | 'aspectMentionCount'>,
): number {
  const words = review.textWordCount ?? (review.hasText ? 12 : 0);
  let detailWeight: number;
  if (words <= 3) detailWeight = 0.25;
  else if (words <= 5) detailWeight = 0.35;
  else if (words <= 10) detailWeight = 0.65;
  else if (words <= 20) detailWeight = 0.9;
  else if (words <= 40) detailWeight = 1;
  else detailWeight = 1.15;
  const aspectCount = Math.max(0, review.aspectMentionCount ?? 0);
  const aspectBoost = 1 + Math.min(0.45, aspectCount * 0.15);
  return Math.round(detailWeight * aspectBoost * 1000) / 1000;
}

function computeWeightedBayesianSmoothedAverage(
  values: WeightedValue[],
  priorMean = 50,
  priorWeight = 5,
): number {
  const totalWeight = values.reduce((acc, item) => acc + item.weight, 0);
  const sum = values.reduce((acc, item) => acc + item.value * item.weight, 0);
  return clamp(0, 100, (sum + priorWeight * priorMean) / (totalWeight + priorWeight));
}

function computeAspectSatisfaction(aspects: ScoringAspectInput[]): number | null {
  const activeAspects = aspects.filter((a) => a.totalMentions > 0);
  if (activeAspects.length === 0) {
    return null;
  }

  let weightedSum = 0;
  let totalSupportWeight = 0;

  for (const aspect of activeAspects) {
    const rawScore =
      (aspect.positiveCount * 100 + aspect.neutralCount * 50 + aspect.mixedCount * 45) /
      aspect.totalMentions;
    // Damping factor ensures a single-mention aspect does not dominate the score
    const supportWeight = Math.min(1, aspect.totalMentions / 5);
    weightedSum += rawScore * supportWeight;
    totalSupportWeight += supportWeight;
  }

  if (totalSupportWeight === 0) {
    return null;
  }

  return round2(clamp(0, 100, weightedSum / totalSupportWeight));
}

function computeExperienceConsistency(scores: WeightedValue[]): number | null {
  if (scores.length < 2) {
    return null;
  }
  const totalWeight = scores.reduce((acc, item) => acc + item.weight, 0);
  if (totalWeight <= 0) return null;
  const mean = scores.reduce((acc, item) => acc + item.value * item.weight, 0) / totalWeight;
  const variance =
    scores.reduce((acc, item) => acc + item.weight * (item.value - mean) ** 2, 0) / totalWeight;
  const stdDev = Math.sqrt(variance);
  // Maximum theoretical stdDev on [0, 100] is 50
  return round2(clamp(0, 100, 100 * (1 - stdDev / 50)));
}

export function calculateTruthScore(input: TruthScoreInput): TruthScoreResult {
  const recentWindowDays = input.recentWindowDays ?? 90;
  const refMs = Date.parse(input.referenceDateIso);
  if (Number.isNaN(refMs)) {
    throw new Error(`Invalid referenceDateIso: ${input.referenceDateIso}`);
  }
  const windowStartMs = refMs - recentWindowDays * 24 * 60 * 60 * 1000;

  const qualifiedReviews = input.reviews.filter((r) => r.qualityClassification === 'QUALIFIED');
  const qualifiedCount = qualifiedReviews.length;

  const experienceScores: WeightedValue[] = [];
  const recentExperienceScores: WeightedValue[] = [];

  for (const review of qualifiedReviews) {
    const exp = computeReviewExperienceScore(review);
    if (exp !== null) {
      const weight = computeReviewEvidenceWeight(review);
      experienceScores.push({ value: exp, weight });
      if (review.reviewDate) {
        const dt = Date.parse(review.reviewDate);
        if (!Number.isNaN(dt) && dt >= windowStartMs && dt <= refMs) {
          recentExperienceScores.push({ value: exp, weight });
        }
      }
    }
  }

  const customerExperience =
    experienceScores.length > 0
      ? round2(computeWeightedBayesianSmoothedAverage(experienceScores))
      : null;

  const aspectSatisfaction = computeAspectSatisfaction(input.aspects);

  const experienceConsistency = computeExperienceConsistency(experienceScores);

  // Require at least 5 recent qualified reviews before publishing recentExperience
  const recentExperience =
    recentExperienceScores.length >= 5
      ? round2(computeWeightedBayesianSmoothedAverage(recentExperienceScores, 50, 3))
      : null;

  const nonInvalidReviews = input.reviews.filter((r) => r.qualityClassification !== 'INVALID');
  const suspiciousCount = nonInvalidReviews.filter(
    (r) => r.qualityClassification === 'SUSPICIOUS_PATTERN',
  ).length;
  const duplicateCount = nonInvalidReviews.filter(
    (r) => r.qualityClassification === 'DUPLICATE',
  ).length;

  const avgQualifiedQuality =
    qualifiedCount > 0
      ? qualifiedReviews.reduce((sum, r) => sum + clamp(0, 100, r.qualityScore), 0) / qualifiedCount
      : 0;

  const nonDuplicateRatio =
    nonInvalidReviews.length > 0 ? 1 - duplicateCount / nonInvalidReviews.length : 0;
  const nonSuspiciousRatio =
    nonInvalidReviews.length > 0 ? 1 - suspiciousCount / nonInvalidReviews.length : 0;

  const reviewEvidenceQuality =
    qualifiedCount > 0
      ? round2(
          clamp(
            0,
            100,
            avgQualifiedQuality * 0.6 + nonDuplicateRatio * 20 + nonSuspiciousRatio * 20,
          ),
        )
      : null;

  const components: TruthScoreComponents = {
    customerExperience,
    aspectSatisfaction,
    experienceConsistency,
    recentExperience,
    reviewEvidenceQuality,
  };

  const availableComponents = (Object.keys(components) as Array<keyof TruthScoreComponents>).filter(
    (key) => components[key] !== null,
  );

  // Eligibility policy (Section 14)
  let eligibility: EligibilityStatus = 'ELIGIBLE';
  let warningLevel: TruthScoreResult['warningLevel'] = 'NONE';
  if (qualifiedCount < 10) {
    eligibility = 'INELIGIBLE';
    warningLevel = 'INSUFFICIENT_EVIDENCE';
  } else if (qualifiedCount < 20) {
    eligibility = 'PRELIMINARY';
    warningLevel = 'LOW_VOLUME';
  }

  // Confidence calculation (deterministic, independent of LLM self-confidence)
  const volumePts = Math.min(1, qualifiedCount / 50) * 35;
  const qualityPts = (avgQualifiedQuality / 100) * 25;
  const completeReviews = qualifiedReviews.filter(
    (r) => r.rating !== null && r.hasText && r.reviewDate !== null && r.hasProvenance,
  ).length;
  const completenessPts = qualifiedCount > 0 ? (completeReviews / qualifiedCount) * 15 : 0;
  const recencyPts = Math.min(1, recentExperienceScores.length / 15) * 15;
  const suspicionPenaltyRatio =
    nonInvalidReviews.length > 0 ? suspiciousCount / nonInvalidReviews.length : 1;
  const integrityPts = clamp(0, 1, 1 - suspicionPenaltyRatio) * 10;

  const confidenceScore = round2(
    clamp(0, 100, volumePts + qualityPts + completenessPts + recencyPts + integrityPts),
  );

  // Truth score calculation with weight renormalization for unavailable components
  let truthScore: number | null = null;
  const effectiveWeights: Record<string, number> = {};

  if (eligibility !== 'INELIGIBLE' && customerExperience !== null) {
    const rawWeightSum = availableComponents.reduce(
      (sum, key) => sum + TRUTH_SCORE_WEIGHTS[key],
      0,
    );

    if (rawWeightSum > 0) {
      let weightedTotal = 0;
      for (const key of availableComponents) {
        const normalizedWeight = TRUTH_SCORE_WEIGHTS[key] / rawWeightSum;
        effectiveWeights[key] = round2(normalizedWeight * 100) / 100;
        weightedTotal += (components[key] as number) * normalizedWeight;
      }
      truthScore = round2(clamp(0, 100, weightedTotal));
    }
  }

  return {
    scoreVersion: TRUTH_SCORE_VERSION,
    truthScore,
    confidenceScore,
    eligibility,
    warningLevel,
    components,
    availableComponents,
    effectiveWeights,
    qualifiedReviewCount: qualifiedCount,
    recentReviewCount: recentExperienceScores.length,
    recentWindowDays,
    calculatedAt: input.referenceDateIso,
  };
}

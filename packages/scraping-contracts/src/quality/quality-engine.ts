import type { ReviewQualityClassification } from '@producttruth/shared-contracts';
import type { NormalizedReview } from '../index.js';

export interface QualityAssessment {
  classification: ReviewQualityClassification;
  qualityScore: number; // 0..100
  reasonCodes: string[];
  signals: {
    wordCount: number;
    hasRating: boolean;
    hasDate: boolean;
    hasProvenance: boolean;
    hasHelpfulVotes: boolean;
    hasVerifiedPurchaseFlag: boolean;
    duplicateSimilarity: number;
    ratingTextMismatch: boolean;
    templateMatch: boolean;
  };
}

const POSITIVE_WORDS = new Set([
  'great',
  'excellent',
  'amazing',
  'outstanding',
  'superb',
  'awesome',
  'love',
  'best',
  'fantastic',
  'impressive',
  'crisp',
  'reliable',
]);

const NEGATIVE_WORDS = new Set([
  'terrible',
  'worst',
  'broken',
  'awful',
  'garbage',
  'waste',
  'disappointing',
  'bad',
  'defective',
  'stopped',
  'useless',
  'poor',
]);

const GENERIC_TEMPLATE_PATTERNS = [
  /best product ever buy now/i,
  /very nice product best quality must buy/i,
  /100% recommended to (everyone|all|friends)/i,
  /nice product good quality ok/i,
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

export function jaccardSimilarity(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export class ReviewQualityEngine {
  assessBatch(
    reviews: Array<{ id: string; contentHash: string; review: NormalizedReview }>,
  ): Map<string, QualityAssessment> {
    const results = new Map<string, QualityAssessment>();
    const seenIds = new Set<string>();
    const seenHashes = new Set<string>();
    const seenTokenHistory: Array<{
      id: string;
      tokens: string[];
      rating?: number;
      reviewDate?: string;
    }> = [];

    for (const item of reviews) {
      const { id, contentHash, review } = item;
      const combined = `${review.title ?? ''} ${review.text ?? ''}`.trim();
      const tokens = tokenize(combined);
      const wordCount = tokens.length;

      const reasonCodes: string[] = [];
      let isDuplicate = false;
      let maxSimilarity = 0;

      if (review.reviewId) {
        if (seenIds.has(review.reviewId)) {
          isDuplicate = true;
          maxSimilarity = 1;
          reasonCodes.push('DUPLICATE_SOURCE_REVIEW_ID');
        }
        seenIds.add(review.reviewId);
      }

      if (!isDuplicate && seenHashes.has(contentHash)) {
        isDuplicate = true;
        maxSimilarity = 1;
        reasonCodes.push('EXACT_CONTENT_HASH_DUPLICATE');
      }
      seenHashes.add(contentHash);

      if (!isDuplicate && tokens.length >= 6) {
        for (const prev of seenTokenHistory) {
          const sim = jaccardSimilarity(tokens, prev.tokens);
          if (sim > maxSimilarity) {
            maxSimilarity = sim;
          }
          // Only flag near-duplicate when similarity is very high AND rating matches
          if (sim >= 0.9 && prev.rating === review.rating) {
            isDuplicate = true;
            reasonCodes.push('NEAR_DUPLICATE_TEXT');
            break;
          }
        }
      }

      seenTokenHistory.push({
        id,
        tokens,
        rating: review.rating,
        reviewDate: review.reviewDate,
      });

      const posHits = tokens.filter((t) => POSITIVE_WORDS.has(t)).length;
      const negHits = tokens.filter((t) => NEGATIVE_WORDS.has(t)).length;
      const normalizedRating =
        review.rating !== undefined && review.ratingScale
          ? review.rating / review.ratingScale
          : undefined;

      const ratingTextMismatch = Boolean(
        (normalizedRating !== undefined &&
          normalizedRating >= 0.8 &&
          negHits >= 2 &&
          posHits === 0) ||
        (normalizedRating !== undefined &&
          normalizedRating <= 0.3 &&
          posHits >= 2 &&
          negHits === 0),
      );

      if (ratingTextMismatch) {
        reasonCodes.push('RATING_TEXT_CONTRADICTION');
      }

      const templateMatch = GENERIC_TEMPLATE_PATTERNS.some((p) => p.test(combined));
      if (templateMatch) {
        reasonCodes.push('REPEATED_TEMPLATE_PHRASE');
      }

      if (wordCount < 4) {
        reasonCodes.push('LOW_WORD_COUNT');
      }

      const hasRating = review.rating !== undefined;
      const hasDate = review.reviewDate !== undefined;
      const hasProvenance = Boolean(review.rawPayloadReference);
      const hasHelpfulVotes = review.helpfulVotes !== undefined;
      const hasVerifiedPurchaseFlag = review.verifiedPurchase !== undefined;

      // Compute quality score (0..100) — verifiedPurchase is informational only, not proof of truth
      let score = 40;
      if (wordCount >= 12) score += 25;
      else if (wordCount >= 5) score += 15;
      if (hasRating) score += 15;
      if (hasDate) score += 10;
      if (hasProvenance) score += 10;
      if (ratingTextMismatch) score -= 35;
      if (templateMatch) score -= 30;
      if (isDuplicate) score = Math.min(score, 15);
      score = Math.max(0, Math.min(100, score));

      let classification: ReviewQualityClassification = 'QUALIFIED';
      if (!hasProvenance) {
        classification = 'INVALID';
      } else if (isDuplicate) {
        classification = 'DUPLICATE';
      } else if (ratingTextMismatch || templateMatch) {
        classification = 'SUSPICIOUS_PATTERN';
      } else if (wordCount < 4) {
        classification = 'LOW_INFORMATION';
      } else if (!hasRating) {
        classification = 'UNCERTAIN';
      }

      results.set(id, {
        classification,
        qualityScore: score,
        reasonCodes,
        signals: {
          wordCount,
          hasRating,
          hasDate,
          hasProvenance,
          hasHelpfulVotes,
          hasVerifiedPurchaseFlag,
          duplicateSimilarity: Math.round(maxSimilarity * 1000) / 1000,
          ratingTextMismatch,
          templateMatch,
        },
      });
    }

    return results;
  }
}

import { createHash } from 'node:crypto';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { NormalizedReview } from '../index.js';

export type RejectionReasonCode =
  | 'INVALID_RATING_BOUNDS'
  | 'INVALID_DATE'
  | 'MISSING_CONTENT'
  | 'MISSING_PROVENANCE'
  | 'IDENTITY_MISMATCH'
  | 'MALFORMED_RECORD';

export interface NormalizationOutcome {
  accepted: boolean;
  review?: NormalizedReview;
  contentHash?: string;
  reasonCodes: RejectionReasonCode[];
  rawRecord: Record<string, unknown>;
}

export interface NormalizerContext {
  marketplace: Marketplace;
  countryCode: string;
  productExternalId: string;
  rawPayloadReference: string;
  scrapedAt?: string;
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const match = value.match(/-?\d+(?:\.\d+)?/);
    if (match?.[0]) {
      const parsed = Number.parseFloat(match[0]);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase().trim();
    if (lower === 'true' || lower === 'verified purchase' || lower === 'certified buyer') {
      return true;
    }
    if (lower === 'false') return false;
  }
  return undefined;
}

function normalizeDate(value: unknown): { iso?: string; invalid: boolean } {
  if (value === undefined || value === null || value === '') {
    return { iso: undefined, invalid: false };
  }
  if (typeof value !== 'string') {
    return { iso: undefined, invalid: true };
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return { iso: undefined, invalid: true };
  }
  return { iso: new Date(parsed).toISOString(), invalid: false };
}

export function computeReviewContentHash(
  title: string | undefined,
  text: string | undefined,
): string {
  const normalized = `${title ?? ''} ${text ?? ''}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(normalized).digest('hex');
}

export class GenericReviewNormalizer {
  normalize(raw: Record<string, unknown>, ctx: NormalizerContext): NormalizationOutcome {
    const reasonCodes: RejectionReasonCode[] = [];

    if (!ctx.rawPayloadReference) {
      reasonCodes.push('MISSING_PROVENANCE');
    }

    const recordExternalId = asOptionalString(raw.productExternalId ?? raw.asin ?? raw.pid);
    if (
      recordExternalId &&
      recordExternalId.toUpperCase() !== ctx.productExternalId.toUpperCase()
    ) {
      reasonCodes.push('IDENTITY_MISMATCH');
    }

    const ratingScale = asOptionalNumber(raw.ratingScale ?? raw.maxRating) ?? 5;
    const rawRating = raw.rating ?? raw.ratingScore ?? raw.stars;
    let rating: number | undefined;
    if (rawRating !== undefined && rawRating !== null && rawRating !== '') {
      rating = asOptionalNumber(rawRating);
      if (rating === undefined || rating < 0 || rating > ratingScale || ratingScale <= 0) {
        reasonCodes.push('INVALID_RATING_BOUNDS');
      }
    }

    const title = asOptionalString(raw.title ?? raw.reviewTitle ?? raw.heading);
    const text = asOptionalString(raw.text ?? raw.reviewText ?? raw.reviewDescription ?? raw.body);
    if (!title && !text) {
      reasonCodes.push('MISSING_CONTENT');
    }

    const dateCheck = normalizeDate(raw.reviewDate ?? raw.date ?? raw.reviewedAt);
    if (dateCheck.invalid) {
      reasonCodes.push('INVALID_DATE');
    }

    const reviewId = asOptionalString(raw.reviewId ?? raw.id ?? raw.sourceReviewId);
    const verifiedPurchase = asOptionalBoolean(
      raw.verifiedPurchase ?? raw.isVerified ?? raw.certifiedBuyer,
    );
    const helpfulVotes = asOptionalNumber(raw.helpfulVotes ?? raw.likes ?? raw.helpful);
    const variant = asOptionalString(raw.variant ?? raw.variantAttributes);
    const sourceUrl = asOptionalString(raw.sourceUrl ?? raw.reviewUrl ?? raw.url);

    if (reasonCodes.length > 0) {
      return {
        accepted: false,
        reasonCodes,
        rawRecord: raw,
      };
    }

    const review: NormalizedReview = {
      marketplace: ctx.marketplace,
      countryCode: ctx.countryCode,
      productExternalId: ctx.productExternalId,
      reviewId,
      rating,
      ratingScale,
      title,
      text,
      reviewDate: dateCheck.iso,
      verifiedPurchase,
      helpfulVotes: helpfulVotes !== undefined ? Math.max(0, Math.round(helpfulVotes)) : undefined,
      variant,
      sourceUrl,
      scrapedAt: ctx.scrapedAt ?? new Date().toISOString(),
      rawPayloadReference: ctx.rawPayloadReference,
    };

    return {
      accepted: true,
      review,
      contentHash: computeReviewContentHash(title, text),
      reasonCodes: [],
      rawRecord: raw,
    };
  }
}

export class AmazonReviewNormalizer extends GenericReviewNormalizer {
  override normalize(raw: Record<string, unknown>, ctx: NormalizerContext): NormalizationOutcome {
    const mapped: Record<string, unknown> = {
      ...raw,
      rating: raw.rating ?? raw.ratingScore,
      title: raw.title ?? raw.reviewTitle,
      text: raw.text ?? raw.reviewDescription,
      reviewDate: raw.reviewDate ?? raw.date,
      verifiedPurchase: raw.verifiedPurchase ?? raw.isVerified,
      helpfulVotes: raw.helpfulVotes ?? raw.reviewReaction,
      productExternalId: raw.productExternalId ?? raw.asin,
    };
    return super.normalize(mapped, ctx);
  }
}

export class FlipkartReviewNormalizer extends GenericReviewNormalizer {
  override normalize(raw: Record<string, unknown>, ctx: NormalizerContext): NormalizationOutcome {
    const mapped: Record<string, unknown> = {
      ...raw,
      rating: raw.rating ?? raw.stars,
      title: raw.title ?? raw.summary,
      text: raw.text ?? raw.comment ?? raw.review,
      reviewDate: raw.reviewDate ?? raw.createdAt,
      verifiedPurchase: raw.verifiedPurchase ?? raw.certifiedBuyer,
      helpfulVotes: raw.helpfulVotes ?? raw.upvotes,
      productExternalId: raw.productExternalId ?? raw.pid,
    };
    return super.normalize(mapped, ctx);
  }
}

export function createReviewNormalizer(marketplace: Marketplace): GenericReviewNormalizer {
  if (marketplace === 'amazon') return new AmazonReviewNormalizer();
  if (marketplace === 'flipkart') return new FlipkartReviewNormalizer();
  return new GenericReviewNormalizer();
}

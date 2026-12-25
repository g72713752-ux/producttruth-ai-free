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
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.replace(/,/g, '');
    const match = normalized.match(/-?\d+(?:\.\d+)?/);
    if (match?.[0]) {
      const parsed = Number.parseFloat(match[0]);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

function parseHelpfulVotes(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();

  const numeric = lower.match(/(\d[\d,]*)/);
  if (numeric?.[1]) {
    const parsed = Number.parseInt(numeric[1].replace(/,/g, ''), 10);
    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed);
    }
  }

  if (/\bno\b|\bzero\b/.test(lower)) {
    return 0;
  }
  for (const [word, valueNumber] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) {
      return valueNumber;
    }
  }
  if (/^\s*an?\s+(?:person|people|reviewer)\b/.test(lower)) {
    return 1;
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

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function parseRelativeDate(lower: string, referenceMs: number): string | undefined {
  if (!/\bago\b/.test(lower) && lower !== 'today' && lower !== 'yesterday') {
    return undefined;
  }
  const ref = new Date(referenceMs);
  if (Number.isNaN(ref.getTime())) return undefined;
  if (lower === 'today') {
    return new Date(
      Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()),
    ).toISOString();
  }
  if (lower === 'yesterday') {
    return new Date(
      Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate() - 1),
    ).toISOString();
  }
  const match = lower.match(
    /\b(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(minute|hour|day|week|month|year)s?\s+ago\b/,
  );
  if (!match?.[1] || !match[2]) return undefined;
  const rawCount = match[1];
  const count =
    rawCount === 'a' || rawCount === 'an'
      ? 1
      : /^\d+$/.test(rawCount)
        ? Number.parseInt(rawCount, 10)
        : (NUMBER_WORDS[rawCount] ?? NaN);
  if (!Number.isFinite(count) || count < 0) return undefined;
  const unitMs: Record<string, number> = {
    minute: 60 * 1000,
    hour: 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  };
  const delta = unitMs[match[2]];
  if (!delta) return undefined;
  return new Date(referenceMs - count * delta).toISOString();
}

function parseLooseDateString(input: string, referenceMs: number): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();

  const relative = parseRelativeDate(lower, referenceMs);
  if (relative) return relative;

  // "Apr, 2023" / "April 2023"
  const monthYear = trimmed.match(/^([A-Za-z]+)\.?,?\s+(\d{4})$/);
  if (monthYear?.[1] && monthYear[2]) {
    const month = MONTH_NAMES[monthYear[1].toLowerCase()];
    if (month) {
      return new Date(Date.UTC(Number.parseInt(monthYear[2], 10), month - 1, 1)).toISOString();
    }
  }

  // "12 January 2025" / "12. Januar 2025"
  const dayMonthYear = trimmed.match(/^(\d{1,2})\.?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/);
  if (dayMonthYear?.[1] && dayMonthYear[2] && dayMonthYear[3]) {
    const month = MONTH_NAMES[dayMonthYear[2].toLowerCase()];
    if (month) {
      return new Date(
        Date.UTC(
          Number.parseInt(dayMonthYear[3], 10),
          month - 1,
          Number.parseInt(dayMonthYear[1], 10),
        ),
      ).toISOString();
    }
  }

  // "January 12, 2025"
  const monthDayYear = trimmed.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (monthDayYear?.[1] && monthDayYear[2] && monthDayYear[3]) {
    const month = MONTH_NAMES[monthDayYear[1].toLowerCase()];
    if (month) {
      return new Date(
        Date.UTC(
          Number.parseInt(monthDayYear[3], 10),
          month - 1,
          Number.parseInt(monthDayYear[2], 10),
        ),
      ).toISOString();
    }
  }

  // Amazon-style "Reviewed in India on 12 January 2025" / "Reviewed in the United States on February 3, 2022"
  const embeddedDayMonthYear = trimmed.match(/\b(\d{1,2}\.?\s+[A-Za-z]+\.?,?\s+\d{4})\b/);
  if (embeddedDayMonthYear?.[1] && embeddedDayMonthYear[1] !== trimmed) {
    const parsed = parseLooseDateString(embeddedDayMonthYear[1], referenceMs);
    if (parsed) return parsed;
  }
  const embeddedMonthDayYear = trimmed.match(/\b([A-Za-z]+\.?\s+\d{1,2},?\s+\d{4})\b/);
  if (embeddedMonthDayYear?.[1] && embeddedMonthDayYear[1] !== trimmed) {
    const parsed = parseLooseDateString(embeddedMonthDayYear[1], referenceMs);
    if (parsed) return parsed;
  }
  const embeddedIso = trimmed.match(/\b(\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?)\b/);
  if (embeddedIso?.[1] && embeddedIso[1] !== trimmed) {
    const parsed = Date.parse(embeddedIso[1]);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }

  const direct = Date.parse(trimmed);
  if (!Number.isNaN(direct)) {
    return new Date(direct).toISOString();
  }
  return undefined;
}

function normalizeDate(
  value: unknown,
  referenceMs = Date.now(),
): { iso?: string; invalid: boolean } {
  if (value === undefined || value === null || value === '') {
    return { iso: undefined, invalid: false };
  }
  if (typeof value !== 'string') {
    return { iso: undefined, invalid: true };
  }
  const parsed = parseLooseDateString(value, referenceMs);
  if (!parsed) {
    return { iso: undefined, invalid: true };
  }
  return { iso: parsed, invalid: false };
}

function formatVariantValue(value: unknown): string | undefined {
  const direct = asOptionalString(value);
  if (direct) return direct;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const key = asOptionalString(record.key ?? record.name ?? record.attribute ?? record.label);
      const val = asOptionalString(record.value ?? record.val);
      if (key && val) parts.push(`${key}: ${val}`);
      else if (val) parts.push(val);
    }
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
  if (value && typeof value === 'object') {
    const parts = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => {
        const text = asOptionalString(val);
        return text ? `${key}: ${text}` : undefined;
      })
      .filter((entry): entry is string => Boolean(entry));
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
  return undefined;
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
  protected getIdentityCandidates(raw: Record<string, unknown>): string[] {
    return [raw.productExternalId, raw.asin, raw.pid]
      .map((value) => asOptionalString(value))
      .filter((value): value is string => Boolean(value));
  }

  normalize(raw: Record<string, unknown>, ctx: NormalizerContext): NormalizationOutcome {
    const reasonCodes: RejectionReasonCode[] = [];

    if (!ctx.rawPayloadReference) {
      reasonCodes.push('MISSING_PROVENANCE');
    }

    const errorCode = asOptionalString(raw.error);
    const errorDescription = asOptionalString(raw.errorDescription);
    if (errorCode || errorDescription) {
      reasonCodes.push('MALFORMED_RECORD');
    }

    const identityCandidates = this.getIdentityCandidates(raw);
    if (
      identityCandidates.length > 0 &&
      !identityCandidates.some(
        (candidate) => candidate.toUpperCase() === ctx.productExternalId.toUpperCase(),
      )
    ) {
      reasonCodes.push('IDENTITY_MISMATCH');
    }

    const ratingScale = asOptionalNumber(raw.ratingScale ?? raw.maxRating ?? raw.rating_scale) ?? 5;
    const rawRating = raw.rating ?? raw.ratingScore ?? raw.stars;
    let rating: number | undefined;
    if (rawRating !== undefined && rawRating !== null && rawRating !== '') {
      rating = asOptionalNumber(rawRating);
      if (rating === undefined || rating < 0 || rating > ratingScale || ratingScale <= 0) {
        reasonCodes.push('INVALID_RATING_BOUNDS');
      }
    }

    const title = asOptionalString(raw.title ?? raw.reviewTitle ?? raw.review_title ?? raw.heading);
    const text = asOptionalString(
      raw.text ??
        raw.reviewText ??
        raw.review_text ??
        raw.reviewDescription ??
        raw.review_description ??
        raw.comment ??
        raw.review ??
        raw.body,
    );
    if (!title && !text) {
      reasonCodes.push('MISSING_CONTENT');
    }

    const referenceMs = ctx.scrapedAt ? Date.parse(ctx.scrapedAt) : Date.now();
    const dateCheck = normalizeDate(
      raw.reviewDate ??
        raw.date ??
        raw.reviewedAt ??
        raw.reviewedIn ??
        raw.createdAt ??
        raw.created,
      Number.isNaN(referenceMs) ? Date.now() : referenceMs,
    );
    if (dateCheck.invalid) {
      reasonCodes.push('INVALID_DATE');
    }

    const reviewId = asOptionalString(
      raw.reviewId ?? raw.review_id ?? raw.id ?? raw.sourceReviewId,
    );
    const verifiedPurchase = asOptionalBoolean(
      raw.verifiedPurchase ??
        raw.verified_purchase ??
        raw.isVerified ??
        raw.certifiedBuyer ??
        raw.verified,
    );
    const reviewerName =
      asOptionalString(raw.author) ??
      asOptionalString(raw.reviewerName) ??
      asOptionalString(raw.reviewer_name) ??
      asOptionalString(raw.reviewer) ??
      asOptionalString(raw.user_name) ??
      asOptionalString(raw.userName);
    const helpfulVotes = parseHelpfulVotes(
      raw.helpfulVotes ??
        raw.helpful_count ??
        raw.reviewReaction ??
        raw.likes ??
        raw.helpful ??
        raw.upvotes,
    );
    const variant =
      formatVariantValue(raw.variant) ??
      formatVariantValue(raw.product_variant) ??
      formatVariantValue(raw.variantAttributes) ??
      formatVariantValue(raw.product_attributes) ??
      formatVariantValue(raw.productAttributes);
    const sourceUrl = asOptionalString(
      raw.sourceUrl ?? raw.reviewUrl ?? raw.review_url ?? raw.url ?? raw.reviewCategoryUrl,
    );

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
      reviewerName,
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
  override getIdentityCandidates(raw: Record<string, unknown>): string[] {
    const product =
      raw.product && typeof raw.product === 'object'
        ? (raw.product as Record<string, unknown>)
        : undefined;
    return [
      ...super.getIdentityCandidates(raw),
      raw.productAsin,
      raw.productOriginalAsin,
      raw.variantAsin,
      product?.asin,
    ]
      .map((value) => asOptionalString(value))
      .filter((value): value is string => Boolean(value));
  }
}

export class FlipkartReviewNormalizer extends GenericReviewNormalizer {
  override getIdentityCandidates(raw: Record<string, unknown>): string[] {
    return [...super.getIdentityCandidates(raw), raw.product_id, raw.page_product_id, raw.productId]
      .map((value) => asOptionalString(value))
      .filter((value): value is string => Boolean(value));
  }
}

export function createReviewNormalizer(marketplace: Marketplace): GenericReviewNormalizer {
  if (marketplace === 'amazon') return new AmazonReviewNormalizer();
  if (marketplace === 'flipkart') return new FlipkartReviewNormalizer();
  return new GenericReviewNormalizer();
}

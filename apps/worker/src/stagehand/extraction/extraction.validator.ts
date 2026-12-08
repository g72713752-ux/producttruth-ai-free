import { z } from 'zod/v4';

export const ExtractedProductSchema = z.object({
  externalProductId: z.string().min(1),
  title: z.string().min(1).max(500),
  brand: z.string().max(200).nullable().optional(),
  category: z.string().max(200).nullable().optional(),
  averageRating: z.number().min(0).max(5).nullable().optional(),
  totalRatingsText: z.string().max(120).nullable().optional(),
});

export type MarketplaceProductData = z.infer<typeof ExtractedProductSchema>;

export const ExtractedReviewCandidateSchema = z.object({
  reviewId: z.string().max(160).optional(),
  rating: z.number().min(0).max(10).optional(),
  ratingScale: z.number().positive().max(10).default(5),
  title: z.string().max(500).optional(),
  text: z.string().min(1).max(15000),
  reviewDate: z.string().max(120).optional(),
  verifiedPurchase: z.boolean().optional(),
  helpfulVotes: z.number().int().nonnegative().optional(),
  variant: z.string().max(300).optional(),
  sourceCardText: z.string().optional(),
});

export type ExtractedReviewCandidate = z.infer<typeof ExtractedReviewCandidateSchema>;

export const StagehandExtractReviewsSchema = z
  .object({
    reviews: z.array(
      z
        .object({
          title: z.string().optional(),
          text: z.string(),
          rating: z.number(),
          date: z.string().optional(),
          verifiedPurchase: z.boolean().optional(),
          helpfulVotes: z.number().optional(),
          variant: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();

export class ExtractionValidator {
  static validateProduct(raw: unknown): MarketplaceProductData {
    return ExtractedProductSchema.parse(raw);
  }

  static validateReviewCandidates(rawList: unknown[]): {
    valid: ExtractedReviewCandidate[];
    invalidReasons: Array<{ index: number; reason: string }>;
  } {
    const valid: ExtractedReviewCandidate[] = [];
    const invalidReasons: Array<{ index: number; reason: string }> = [];

    rawList.forEach((item, index) => {
      const parsed = ExtractedReviewCandidateSchema.safeParse(item);
      if (!parsed.success) {
        invalidReasons.push({
          index,
          reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        });
        return;
      }
      if (parsed.data.rating !== undefined && parsed.data.rating > parsed.data.ratingScale) {
        invalidReasons.push({
          index,
          reason: `Rating ${parsed.data.rating} exceeds ratingScale ${parsed.data.ratingScale}`,
        });
        return;
      }
      valid.push(parsed.data);
    });

    return { valid, invalidReasons };
  }
}

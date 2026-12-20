import { z } from 'zod/v4';

export const AmazonDomReviewCardSchema = z.object({
  reviewId: z.string().optional(),
  title: z.string().optional(),
  text: z.string(),
  ratingText: z.string().optional(),
  dateText: z.string().optional(),
  verifiedText: z.string().optional(),
  helpfulText: z.string().optional(),
  variantText: z.string().optional(),
  sourceCardText: z.string(),
});

export type AmazonDomReviewCard = z.infer<typeof AmazonDomReviewCardSchema>;

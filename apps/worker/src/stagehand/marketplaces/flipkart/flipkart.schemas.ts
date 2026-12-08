import { z } from 'zod/v4';

export const FlipkartDomReviewCardSchema = z.object({
  reviewId: z.string().optional(),
  title: z.string().optional(),
  text: z.string(),
  ratingText: z.string().optional(),
  dateText: z.string().optional(),
  certifiedText: z.string().optional(),
  helpfulText: z.string().optional(),
  sourceCardText: z.string(),
});

export type FlipkartDomReviewCard = z.infer<typeof FlipkartDomReviewCardSchema>;

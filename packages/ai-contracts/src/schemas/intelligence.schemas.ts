import { z } from 'zod';
import { SENTIMENT_LABELS, SUSPICION_LEVELS } from '@producttruth/shared-contracts';

export const CATEGORY_ASPECT_TAXONOMIES: Readonly<Record<string, readonly string[]>> = {
  electronics: [
    'battery',
    'camera',
    'display',
    'performance',
    'audio',
    'build_quality',
    'durability',
    'connectivity',
    'charging',
    'heating',
    'comfort',
    'microphone',
  ],
  fashion: ['fit', 'fabric', 'comfort', 'stitching', 'size_accuracy', 'durability', 'value'],
  home_appliances: [
    'efficiency',
    'noise',
    'build_quality',
    'performance',
    'maintenance',
    'reliability',
  ],
  general: ['quality', 'performance', 'durability', 'usability', 'value', 'support'],
};

export function getAspectTaxonomyForCategory(category?: string | null): readonly string[] {
  const key = (category ?? 'general').toLowerCase().trim();
  return CATEGORY_ASPECT_TAXONOMIES[key] ?? CATEGORY_ASPECT_TAXONOMIES.general!;
}

export const SentimentClassificationOutputSchema = z.object({
  items: z.array(
    z.object({
      reviewId: z.string().min(1),
      sentimentLabel: z.enum(SENTIMENT_LABELS),
      positiveProb: z.number().min(0).max(1),
      neutralProb: z.number().min(0).max(1),
      negativeProb: z.number().min(0).max(1),
      confidence: z.number().min(0).max(1),
    }),
  ),
});

export type SentimentClassificationOutput = z.infer<typeof SentimentClassificationOutputSchema>;

export const AspectExtractionOutputSchema = z.object({
  items: z.array(
    z.object({
      reviewId: z.string().min(1),
      aspects: z.array(
        z.object({
          normalizedAspect: z.string().min(1),
          originalWording: z.string().min(1),
          sentimentLabel: z.enum(SENTIMENT_LABELS),
          evidenceSnippet: z.string().min(1).max(300),
          confidence: z.number().min(0).max(1),
        }),
      ),
    }),
  ),
});

export type AspectExtractionOutput = z.infer<typeof AspectExtractionOutputSchema>;

export const SuspiciousPatternSummarySchema = z.object({
  suspicionLevel: z.enum(SUSPICION_LEVELS),
  patternsDetected: z.array(
    z.object({
      patternType: z.string().min(1),
      severity: z.enum(['LOW', 'MEDIUM', 'HIGH']),
      explanation: z.string().min(1),
      affectedReviewIds: z.array(z.string()),
    }),
  ),
});

export type SuspiciousPatternSummary = z.infer<typeof SuspiciousPatternSummarySchema>;

export const AssistantAnswerSchema = z.object({
  answer: z.string().min(1),
  insufficientEvidence: z.boolean(),
  citedReviewIds: z.array(z.string()),
  keyTakeaways: z.array(z.string()),
});

export type AssistantAnswerOutput = z.infer<typeof AssistantAnswerSchema>;

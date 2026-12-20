import type {
  ReviewQualityClassification,
  SentimentLabel,
  SuspicionLevel,
} from '@producttruth/shared-contracts';
import type { AIProvider } from '../index.js';
import {
  buildAspectSystemPrompt,
  buildSentimentSystemPrompt,
  PROMPT_VERSIONS,
  wrapUntrustedReviewPayload,
} from '../prompts/prompt-templates.js';
import {
  AspectExtractionOutputSchema,
  getAspectTaxonomyForCategory,
  SentimentClassificationOutputSchema,
} from '../schemas/intelligence.schemas.js';

export interface IntelligenceReviewRecord {
  id: string;
  title?: string;
  text?: string;
  rating?: number;
  ratingScale?: number;
  reviewDate?: string;
  qualityClassification: ReviewQualityClassification;
  qualityReasonCodes: string[];
}

export interface ReviewSentimentResult {
  reviewId: string;
  sentimentLabel: SentimentLabel;
  positiveProb: number;
  neutralProb: number;
  negativeProb: number;
  confidence: number;
  providerId: string;
  model: string;
  promptVersion: string;
  analyzedAt: string;
}

export interface ExtractedAspectItem {
  reviewId: string;
  normalizedAspect: string;
  originalWording: string;
  sentimentLabel: SentimentLabel;
  evidenceSnippet: string;
  confidence: number;
}

export interface AspectSummaryResult {
  aspectName: string;
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
  mixedCount: number;
  totalMentions: number;
  aspectScore: number;
  confidence: number;
  uncertaintyNote: string | null;
}

export interface SuspiciousPatternReport {
  suspicionLevel: SuspicionLevel;
  patterns: Array<{
    patternType: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH';
    explanation: string;
    affectedReviewIds: string[];
  }>;
}

export interface ReviewTrendReport {
  sufficientData: boolean;
  recentWindowStart: string | null;
  recentWindowEnd: string | null;
  recentReviewCount: number;
  olderReviewCount: number;
  recentPositiveRate: number | null;
  olderPositiveRate: number | null;
  recentNegativeRate: number | null;
  olderNegativeRate: number | null;
  negativeComplaintDelta: number | null;
  summary: string;
}

export interface EvidenceInsightItem {
  insightType: 'STRENGTH' | 'WEAKNESS' | 'FEATURE_REQUEST' | 'TREND' | 'SUSPICIOUS_ACTIVITY';
  title: string;
  summary: string;
  aspect?: string;
  sentiment?: SentimentLabel;
  reviewIds: string[];
  evidenceSnippets: string[];
  suspicionLevel?: SuspicionLevel;
}

export interface AIExecutionRecord {
  taskType: string;
  providerId: string;
  model: string;
  promptVersion: string;
  durationMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export class ProductIntelligencePipeline {
  readonly executions: AIExecutionRecord[] = [];

  constructor(private readonly aiProvider: AIProvider) {}

  async runSentimentAnalysis(
    reviews: IntelligenceReviewRecord[],
  ): Promise<ReviewSentimentResult[]> {
    const eligible = reviews.filter((r) => r.qualityClassification !== 'INVALID');
    if (eligible.length === 0) return [];

    const results: ReviewSentimentResult[] = [];
    const batchSize = 5;
    const nowIso = new Date().toISOString();

    const batches: IntelligenceReviewRecord[][] = [];
    for (let i = 0; i < eligible.length; i += batchSize) {
      batches.push(eligible.slice(i, i + batchSize));
    }

    for (let b = 0; b < batches.length; b += 2) {
      const chunk = batches.slice(b, b + 2);
      const responses = await Promise.all(
        chunk.map((batch) =>
          this.aiProvider
            .generateStructured({
              taskType: 'SENTIMENT_CLASSIFICATION',
              promptVersion: PROMPT_VERSIONS.SENTIMENT,
              systemInstruction: buildSentimentSystemPrompt(),
              userPayload: wrapUntrustedReviewPayload({
                reviews: batch.map((r) => ({
                  reviewId: r.id,
                  title: r.title,
                  text: r.text,
                  rating: r.rating,
                  ratingScale: r.ratingScale,
                })),
              }),
              schema: SentimentClassificationOutputSchema,
            })
            .then((aiResult) => ({ batch, aiResult })),
        ),
      );

      for (const { batch, aiResult } of responses) {
        this.executions.push({
          taskType: aiResult.taskType,
          providerId: aiResult.providerId,
          model: aiResult.model,
          promptVersion: aiResult.promptVersion,
          durationMs: aiResult.durationMs,
          totalTokens: aiResult.tokenUsage?.totalTokens ?? 0,
          estimatedCostUsd: aiResult.estimatedCostUsd ?? 0,
        });

        const allowedIds = new Set(batch.map((item) => item.id));
        for (const item of aiResult.data.items) {
          if (!allowedIds.has(item.reviewId)) continue;
          results.push({
            ...item,
            providerId: aiResult.providerId,
            model: aiResult.model,
            promptVersion: aiResult.promptVersion,
            analyzedAt: nowIso,
          });
        }
      }
    }

    return results;
  }

  async runAspectExtraction(
    reviews: IntelligenceReviewRecord[],
    category?: string | null,
  ): Promise<{
    reviewAspects: ExtractedAspectItem[];
    aspectSummaries: AspectSummaryResult[];
  }> {
    const qualified = reviews.filter((r) => r.qualityClassification === 'QUALIFIED');
    if (qualified.length === 0) {
      return { reviewAspects: [], aspectSummaries: [] };
    }

    const taxonomy = getAspectTaxonomyForCategory(category);
    const extractedAll: ExtractedAspectItem[] = [];
    const batchSize = 4;

    const batches: IntelligenceReviewRecord[][] = [];
    for (let i = 0; i < qualified.length; i += batchSize) {
      batches.push(qualified.slice(i, i + batchSize));
    }

    for (let b = 0; b < batches.length; b += 2) {
      const chunk = batches.slice(b, b + 2);
      const responses = await Promise.all(
        chunk.map((batch) =>
          this.aiProvider
            .generateStructured({
              taskType: 'ASPECT_EXTRACTION',
              promptVersion: PROMPT_VERSIONS.ASPECTS,
              systemInstruction: buildAspectSystemPrompt(taxonomy),
              userPayload: wrapUntrustedReviewPayload({
                taxonomy,
                reviews: batch.map((r) => ({
                  reviewId: r.id,
                  title: r.title,
                  text: r.text,
                  rating: r.rating,
                  ratingScale: r.ratingScale,
                })),
              }),
              schema: AspectExtractionOutputSchema,
            })
            .then((aiResult) => ({ batch, aiResult })),
        ),
      );

      for (const { batch, aiResult } of responses) {
        this.executions.push({
          taskType: aiResult.taskType,
          providerId: aiResult.providerId,
          model: aiResult.model,
          promptVersion: aiResult.promptVersion,
          durationMs: aiResult.durationMs,
          totalTokens: aiResult.tokenUsage?.totalTokens ?? 0,
          estimatedCostUsd: aiResult.estimatedCostUsd ?? 0,
        });

        const allowedIds = new Set(batch.map((item) => item.id));
        const allowedAspects = new Set(taxonomy);

        for (const item of aiResult.data.items) {
          if (!allowedIds.has(item.reviewId)) continue;
          for (const asp of item.aspects) {
            if (!allowedAspects.has(asp.normalizedAspect)) continue;
            extractedAll.push({
              reviewId: item.reviewId,
              normalizedAspect: asp.normalizedAspect,
              originalWording: asp.originalWording,
              sentimentLabel: asp.sentimentLabel,
              evidenceSnippet: asp.evidenceSnippet,
              confidence: asp.confidence,
            });
          }
        }
      }
    }

    const grouped = new Map<string, ExtractedAspectItem[]>();
    for (const item of extractedAll) {
      const list = grouped.get(item.normalizedAspect) ?? [];
      list.push(item);
      grouped.set(item.normalizedAspect, list);
    }

    const aspectSummaries: AspectSummaryResult[] = [];
    for (const [aspectName, items] of grouped.entries()) {
      const positiveCount = items.filter((i) => i.sentimentLabel === 'POSITIVE').length;
      const negativeCount = items.filter((i) => i.sentimentLabel === 'NEGATIVE').length;
      const neutralCount = items.filter((i) => i.sentimentLabel === 'NEUTRAL').length;
      const mixedCount = items.filter((i) => i.sentimentLabel === 'MIXED').length;
      const totalMentions = items.length;

      const rawScore =
        (positiveCount * 100 + neutralCount * 50 + mixedCount * 45) / Math.max(1, totalMentions);
      const confidence = Math.min(1, totalMentions / 10);

      aspectSummaries.push({
        aspectName,
        positiveCount,
        negativeCount,
        neutralCount,
        mixedCount,
        totalMentions,
        aspectScore: Math.round(rawScore * 100) / 100,
        confidence: Math.round(confidence * 1000) / 1000,
        uncertaintyNote:
          totalMentions < 3 ? `Low mention count (${totalMentions}); interpret cautiously.` : null,
      });
    }

    aspectSummaries.sort((a, b) => b.totalMentions - a.totalMentions);
    return { reviewAspects: extractedAll, aspectSummaries };
  }

  detectSuspiciousPatterns(reviews: IntelligenceReviewRecord[]): SuspiciousPatternReport {
    const validReviews = reviews.filter((r) => r.qualityClassification !== 'INVALID');
    if (validReviews.length < 5) {
      return {
        suspicionLevel: 'INSUFFICIENT_EVIDENCE',
        patterns: [
          {
            patternType: 'INSUFFICIENT_SAMPLE',
            severity: 'LOW',
            explanation: `Only ${validReviews.length} non-invalid reviews available; at least 5 are required to evaluate suspicious patterns.`,
            affectedReviewIds: [],
          },
        ],
      };
    }

    const patterns: SuspiciousPatternReport['patterns'] = [];

    const templateReviews = validReviews.filter((r) =>
      r.qualityReasonCodes.includes('REPEATED_TEMPLATE_PHRASE'),
    );
    if (templateReviews.length >= 2) {
      patterns.push({
        patternType: 'REPEATED_TEMPLATE_PHRASING',
        severity: templateReviews.length >= 4 ? 'HIGH' : 'MEDIUM',
        explanation: `${templateReviews.length} reviews share repetitive promotional phrasing templates.`,
        affectedReviewIds: templateReviews.map((r) => r.id),
      });
    }

    const contradictoryReviews = validReviews.filter((r) =>
      r.qualityReasonCodes.includes('RATING_TEXT_CONTRADICTION'),
    );
    if (contradictoryReviews.length >= 1) {
      patterns.push({
        patternType: 'RATING_TEXT_CONTRADICTION',
        severity: contradictoryReviews.length >= 3 ? 'HIGH' : 'MEDIUM',
        explanation: `${contradictoryReviews.length} reviews show sharp contradiction between star rating and review wording.`,
        affectedReviewIds: contradictoryReviews.map((r) => r.id),
      });
    }

    const duplicateReviews = validReviews.filter((r) => r.qualityClassification === 'DUPLICATE');
    if (duplicateReviews.length >= 2) {
      patterns.push({
        patternType: 'DUPLICATE_CONTENT_CLUSTER',
        severity: duplicateReviews.length / validReviews.length > 0.25 ? 'HIGH' : 'MEDIUM',
        explanation: `${duplicateReviews.length} reviews are exact or near-duplicates within the collected sample.`,
        affectedReviewIds: duplicateReviews.map((r) => r.id),
      });
    }

    // Burst detection: 4+ reviews within any 15-minute window
    const dated = validReviews
      .filter((r) => r.reviewDate && !Number.isNaN(Date.parse(r.reviewDate)))
      .map((r) => ({ id: r.id, ts: Date.parse(r.reviewDate as string) }))
      .sort((a, b) => a.ts - b.ts);

    const burstIds = new Set<string>();
    for (let i = 0; i < dated.length; i++) {
      const windowIds = [dated[i]!.id];
      for (let j = i + 1; j < dated.length; j++) {
        if (dated[j]!.ts - dated[i]!.ts <= 15 * 60 * 1000) {
          windowIds.push(dated[j]!.id);
        }
      }
      if (windowIds.length >= 4) {
        windowIds.forEach((id) => burstIds.add(id));
      }
    }

    if (burstIds.size >= 4) {
      patterns.push({
        patternType: 'TEMPORAL_REVIEW_BURST',
        severity: 'MEDIUM',
        explanation: `${burstIds.size} reviews were posted within tight 15-minute burst windows.`,
        affectedReviewIds: Array.from(burstIds),
      });
    }

    let suspicionLevel: SuspicionLevel = 'LOW_SUSPICION';
    if (patterns.some((p) => p.severity === 'HIGH') || patterns.length >= 3) {
      suspicionLevel = 'HIGH_SUSPICION';
    } else if (patterns.length > 0) {
      suspicionLevel = 'MODERATE_SUSPICION';
    }

    return { suspicionLevel, patterns };
  }

  analyzeTrends(
    reviews: IntelligenceReviewRecord[],
    sentiments: ReviewSentimentResult[],
    referenceDateIso: string,
    recentWindowDays = 90,
  ): ReviewTrendReport {
    const sentimentById = new Map(sentiments.map((s) => [s.reviewId, s]));
    const refMs = Date.parse(referenceDateIso);
    const windowStartMs = refMs - recentWindowDays * 24 * 60 * 60 * 1000;

    const datedQualified = reviews.filter(
      (r) =>
        r.qualityClassification === 'QUALIFIED' &&
        r.reviewDate &&
        !Number.isNaN(Date.parse(r.reviewDate)),
    );

    const recent = datedQualified.filter(
      (r) => Date.parse(r.reviewDate as string) >= windowStartMs,
    );
    const older = datedQualified.filter((r) => Date.parse(r.reviewDate as string) < windowStartMs);

    if (recent.length < 5 || older.length < 5) {
      return {
        sufficientData: false,
        recentWindowStart: new Date(windowStartMs).toISOString(),
        recentWindowEnd: new Date(refMs).toISOString(),
        recentReviewCount: recent.length,
        olderReviewCount: older.length,
        recentPositiveRate: null,
        olderPositiveRate: null,
        recentNegativeRate: null,
        olderNegativeRate: null,
        negativeComplaintDelta: null,
        summary: `Insufficient dated observations (${recent.length} recent vs ${older.length} older; minimum 5 in each window required) to infer a reliable sentiment trend.`,
      };
    }

    const calcRates = (list: IntelligenceReviewRecord[]) => {
      let pos = 0;
      let neg = 0;
      for (const r of list) {
        const s = sentimentById.get(r.id);
        if (s?.sentimentLabel === 'POSITIVE') pos++;
        if (s?.sentimentLabel === 'NEGATIVE') neg++;
      }
      return {
        posRate: Math.round((pos / list.length) * 1000) / 10,
        negRate: Math.round((neg / list.length) * 1000) / 10,
      };
    };

    const recentRates = calcRates(recent);
    const olderRates = calcRates(older);
    const delta = Math.round((recentRates.negRate - olderRates.negRate) * 10) / 10;

    const direction =
      delta >= 10
        ? `Negative complaints increased by ${delta} percentage points in the last ${recentWindowDays} days.`
        : delta <= -10
          ? `Negative complaints decreased by ${Math.abs(delta)} percentage points in the last ${recentWindowDays} days.`
          : `Negative complaint rate remained relatively stable (${delta >= 0 ? '+' : ''}${delta} pp) over the last ${recentWindowDays} days.`;

    return {
      sufficientData: true,
      recentWindowStart: new Date(windowStartMs).toISOString(),
      recentWindowEnd: new Date(refMs).toISOString(),
      recentReviewCount: recent.length,
      olderReviewCount: older.length,
      recentPositiveRate: recentRates.posRate,
      olderPositiveRate: olderRates.posRate,
      recentNegativeRate: recentRates.negRate,
      olderNegativeRate: olderRates.negRate,
      negativeComplaintDelta: delta,
      summary: direction,
    };
  }

  buildEvidenceInsights(params: {
    reviews: IntelligenceReviewRecord[];
    aspectSummaries: AspectSummaryResult[];
    reviewAspects: ExtractedAspectItem[];
    suspiciousReport: SuspiciousPatternReport;
    trendReport: ReviewTrendReport;
  }): EvidenceInsightItem[] {
    const insights: EvidenceInsightItem[] = [];
    const requestSignal =
      /\b(?:wish(?:es)?|would (?:like|love)|should (?:have|include|support|add)|could (?:add|include|support)|please (?:add|include|consider)|would be (?:nice|great|better) to|need (?:an?|more|better|improved) (?:feature|option|support|functionality))\b/i;

    const featureRequests = params.reviews
      .filter((review) => review.qualityClassification === 'QUALIFIED')
      .flatMap((review) => {
        const text = [review.title, review.text].filter(Boolean).join(' — ').trim();
        return text && requestSignal.test(text)
          ? [{ reviewId: review.id, evidence: text.slice(0, 320) }]
          : [];
      });

    if (featureRequests.length > 0) {
      insights.push({
        insightType: 'FEATURE_REQUEST',
        title: 'Customer-stated feature requests',
        summary: `${featureRequests.length} qualified review${featureRequests.length === 1 ? '' : 's'} contain an explicit request or suggestion. These are customer statements, not validated product requirements.`,
        reviewIds: Array.from(new Set(featureRequests.map((item) => item.reviewId))).slice(0, 100),
        evidenceSnippets: featureRequests.slice(0, 4).map((item) => item.evidence),
      });
    }

    const strengths = params.aspectSummaries
      .filter((a) => a.totalMentions >= 2 && a.aspectScore >= 70)
      .slice(0, 4);

    for (const strength of strengths) {
      const supporting = params.reviewAspects.filter(
        (ra) => ra.normalizedAspect === strength.aspectName && ra.sentimentLabel === 'POSITIVE',
      );
      if (supporting.length === 0) continue;

      insights.push({
        insightType: 'STRENGTH',
        title: `Strong customer satisfaction on ${strength.aspectName.replace(/_/g, ' ')}`,
        summary: `${strength.positiveCount} of ${strength.totalMentions} mentions for ${strength.aspectName.replace(/_/g, ' ')} were positive (score ${strength.aspectScore}/100).`,
        aspect: strength.aspectName,
        sentiment: 'POSITIVE',
        reviewIds: Array.from(new Set(supporting.map((s) => s.reviewId))).slice(0, 6),
        evidenceSnippets: supporting.map((s) => s.evidenceSnippet).slice(0, 4),
      });
    }

    const weaknesses = params.aspectSummaries
      .filter((a) => a.totalMentions >= 2 && (a.negativeCount > 0 || a.aspectScore < 65))
      .sort((a, b) => a.aspectScore - b.aspectScore)
      .slice(0, 4);

    for (const weakness of weaknesses) {
      const supporting = params.reviewAspects.filter(
        (ra) =>
          ra.normalizedAspect === weakness.aspectName &&
          (ra.sentimentLabel === 'NEGATIVE' || ra.sentimentLabel === 'MIXED'),
      );
      if (supporting.length === 0) continue;

      insights.push({
        insightType: 'WEAKNESS',
        title: `Reported concerns around ${weakness.aspectName.replace(/_/g, ' ')}`,
        summary: `${weakness.negativeCount} negative and ${weakness.mixedCount} mixed mentions out of ${weakness.totalMentions} total mentions (score ${weakness.aspectScore}/100).`,
        aspect: weakness.aspectName,
        sentiment: 'NEGATIVE',
        reviewIds: Array.from(new Set(supporting.map((s) => s.reviewId))).slice(0, 6),
        evidenceSnippets: supporting.map((s) => s.evidenceSnippet).slice(0, 4),
      });
    }

    insights.push({
      insightType: 'TREND',
      title: 'Review sentiment trend over time',
      summary: params.trendReport.summary,
      reviewIds: [],
      evidenceSnippets: [],
    });

    if (params.suspiciousReport.patterns.length > 0) {
      const topPattern = params.suspiciousReport.patterns[0]!;
      insights.push({
        insightType: 'SUSPICIOUS_ACTIVITY',
        title: `Suspicious-pattern level: ${params.suspiciousReport.suspicionLevel}`,
        summary: params.suspiciousReport.patterns.map((p) => p.explanation).join(' '),
        reviewIds: topPattern.affectedReviewIds.slice(0, 8),
        evidenceSnippets: [],
        suspicionLevel: params.suspiciousReport.suspicionLevel,
      });
    }

    return insights;
  }

  recommendForPreferences(params: {
    products: Array<{
      productId: string;
      name: string;
      truthScore: number | null;
      confidenceScore: number;
      aspects: AspectSummaryResult[];
    }>;
    preferredAspects: string[];
  }): {
    bestMatchProductId: string | null;
    rationale: string;
    preferenceScores: Array<{ productId: string; name: string; fitScore: number; note: string }>;
  } {
    if (params.products.length === 0) {
      return {
        bestMatchProductId: null,
        rationale: 'No products provided for recommendation.',
        preferenceScores: [],
      };
    }

    const scored = params.products.map((product) => {
      if (product.truthScore === null || product.confidenceScore < 35) {
        return {
          productId: product.productId,
          name: product.name,
          fitScore: 0,
          note: 'Insufficient verified evidence or low confidence to recommend reliably.',
        };
      }

      const matchedAspects = params.preferredAspects
        .map((pref) => product.aspects.find((a) => a.aspectName === pref))
        .filter((a): a is AspectSummaryResult => Boolean(a));

      const aspectAvg =
        matchedAspects.length > 0
          ? matchedAspects.reduce((sum, a) => sum + a.aspectScore, 0) / matchedAspects.length
          : product.truthScore;

      const fitScore = Math.round((product.truthScore * 0.6 + aspectAvg * 0.4) * 100) / 100;
      const note =
        matchedAspects.length > 0
          ? `Strong alignment on ${matchedAspects.map((a) => `${a.aspectName} (${a.aspectScore}/100)`).join(', ')} with ${product.confidenceScore}/100 evidence confidence.`
          : `Based on overall Truth Score ${product.truthScore}/100 and ${product.confidenceScore}/100 confidence (declared preferences had limited aspect mentions).`;

      return { productId: product.productId, name: product.name, fitScore, note };
    });

    scored.sort((a, b) => b.fitScore - a.fitScore);
    const top = scored[0]!;
    return {
      bestMatchProductId: top.fitScore > 0 ? top.productId : null,
      rationale:
        top.fitScore > 0
          ? `${top.name} aligns best with your declared priorities (${params.preferredAspects.join(', ') || 'overall reliability'}). ${top.note}`
          : 'Insufficient evidence across candidate products to make a reliable recommendation.',
      preferenceScores: scored,
    };
  }
}

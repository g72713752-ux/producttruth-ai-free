import type {
  BrowserExtractionContext,
  MarketplaceBrowserAdapter,
  ReviewExtractionPage,
  VerifiedExtractedReview,
} from '../marketplaces/adapter.interface.js';
import type { StagehandMetricsCollector } from '../observability/stagehand.metrics.js';
import { StagehandExtractionError } from './extraction.errors.js';
import { ExtractionEvidenceVerifier } from './extraction.evidence.js';
import { computePageFingerprint } from './extraction.fingerprint.js';
import { ExtractionValidator, StagehandExtractReviewsSchema } from './extraction.validator.js';

export const EXTRACTION_VERSION = 'stagehand-extract-v1.0.0';

export class ThreeStageExtractionStrategy {
  static async extractPageReviews(params: {
    adapter: MarketplaceBrowserAdapter;
    context: BrowserExtractionContext;
    metrics: StagehandMetricsCollector;
  }): Promise<ReviewExtractionPage> {
    const { adapter, context, metrics } = params;
    const pageUrl = await context.page.url();
    const pageTitle = await context.page.title();

    // LEVEL 1: Deterministic DOM selector extraction
    const domResult = await adapter.extractReviewsDom(context);
    const domValidated = ExtractionValidator.validateReviewCandidates(domResult.candidates);

    if (domValidated.valid.length > 0) {
      const fingerprint = computePageFingerprint({
        url: pageUrl,
        title: domResult.pageTitle || pageTitle,
        reviewSnippets: domValidated.valid.map((r) => r.text),
      });

      const verified: VerifiedExtractedReview[] = domValidated.valid.map((candidate, idx) => ({
        candidate,
        evidence: ExtractionEvidenceVerifier.buildEvidence({
          pageUrl,
          pageType: 'REVIEW_PAGE',
          productExternalId: context.resolved.externalProductId,
          extractionMethod: 'DOM_SELECTOR',
          extractionVersion: EXTRACTION_VERSION,
          pageFingerprint: fingerprint,
          rawRecordReference: `${pageUrl}#dom-${context.pageNumber}-${idx}`,
          evidenceText: candidate.sourceCardText ?? `${candidate.title ?? ''} ${candidate.text}`,
          sourcePosition: idx,
        }),
      }));

      metrics.record({
        reviewsExtracted: verified.length,
        reviewsValidated: verified.length,
      });

      return {
        pageUrl,
        pageType: 'REVIEW_PAGE',
        pageFingerprint: fingerprint,
        extractionMethod: 'DOM_SELECTOR',
        adapterVersion: adapter.adapterVersion,
        extractionVersion: EXTRACTION_VERSION,
        reviews: verified,
        invalidRecords: domValidated.invalidReasons,
        usedFallback: false,
        tokensUsed: 0,
      };
    }

    // Check if the page legitimately has zero reviews before triggering AI fallback
    const pageCheck = await adapter.detectPageType(context.page);
    if (pageCheck.pageType === 'EMPTY_RESULTS') {
      const fingerprint = computePageFingerprint({
        url: pageUrl,
        title: pageTitle,
        reviewSnippets: ['EMPTY_RESULTS'],
      });
      return {
        pageUrl,
        pageType: 'EMPTY_RESULTS',
        pageFingerprint: fingerprint,
        extractionMethod: 'DOM_SELECTOR',
        adapterVersion: adapter.adapterVersion,
        extractionVersion: EXTRACTION_VERSION,
        reviews: [],
        invalidRecords: [],
        usedFallback: false,
        tokensUsed: 0,
      };
    }

    // LEVEL 2: Stagehand Adaptive Extraction (observe + extract) when model is configured
    if (!context.allowStagehandFallback) {
      throw new StagehandExtractionError(
        'UNSUPPORTED_PAGE_STRUCTURE',
        `DOM extraction found 0 review cards on ${pageUrl} and Stagehand adaptive model fallback is not configured.`,
      );
    }

    metrics.record({ selectorFallbacksUsed: 1 });

    const observeStart = Date.now();
    const observed = await context.stagehand.observe(
      'find the customer review cards and the link or button used to move to the next reviews page',
      { page: context.page, timeout: context.pageTimeoutMs },
    );
    const observeTokens = observed.metadata?.usage
      ? observed.metadata.usage.inputTokens + observed.metadata.usage.outputTokens
      : 0;
    metrics.record({
      observeMs: Date.now() - observeStart,
      modelTokensTotal: observeTokens,
    });

    if (!observed.data || observed.data.length === 0) {
      throw new StagehandExtractionError(
        'UNSUPPORTED_PAGE_STRUCTURE',
        'Stagehand observe() returned no actionable review elements on this page.',
      );
    }

    const extractStart = Date.now();
    const extracted = await context.stagehand.extract(
      'Extract the individual visible customer reviews from this page. Preserve the exact original review wording. Do not infer missing fields and do not include navigation or product summary text.',
      StagehandExtractReviewsSchema,
      { page: context.page, timeout: context.pageTimeoutMs },
    );
    const extractTokens = extracted.metadata?.usage
      ? extracted.metadata.usage.inputTokens + extracted.metadata.usage.outputTokens
      : 0;
    metrics.record({
      extractMs: Date.now() - extractStart,
      modelTokensTotal: extractTokens,
    });

    const mappedCandidates = extracted.data.reviews.map((r) => ({
      title: r.title,
      text: r.text,
      rating: r.rating,
      ratingScale: 5,
      reviewDate: r.date,
      verifiedPurchase: r.verifiedPurchase,
      helpfulVotes: r.helpfulVotes,
      variant: r.variant,
    }));

    const aiValidated = ExtractionValidator.validateReviewCandidates(mappedCandidates);
    const rawPageBodyText = await context.page.evaluate(() => document.body?.innerText ?? '');
    const sourceLines = rawPageBodyText
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 10);

    const fingerprint = computePageFingerprint({
      url: pageUrl,
      title: pageTitle,
      reviewSnippets: aiValidated.valid.map((r) => r.text),
    });

    const verified: VerifiedExtractedReview[] = [];
    const rejectedEvidence: Array<{ index: number; reason: string }> = [
      ...aiValidated.invalidReasons,
    ];

    aiValidated.valid.forEach((candidate, idx) => {
      const check = ExtractionEvidenceVerifier.verifyAgainstSourceText({
        extractedText: candidate.text,
        sourceCardsText: domResult.rawCardTexts.length > 0 ? domResult.rawCardTexts : sourceLines,
      });

      if (!check.verified) {
        rejectedEvidence.push({
          index: idx,
          reason:
            'UNGROUNDED_EXTRACTION: Extracted review text could not be verified against source DOM.',
        });
        return;
      }

      verified.push({
        candidate,
        evidence: ExtractionEvidenceVerifier.buildEvidence({
          pageUrl,
          pageType: 'REVIEW_PAGE',
          productExternalId: context.resolved.externalProductId,
          extractionMethod: 'STAGEHAND_EXTRACT',
          extractionVersion: EXTRACTION_VERSION,
          pageFingerprint: fingerprint,
          rawRecordReference: `${pageUrl}#stagehand-${context.pageNumber}-${idx}`,
          evidenceText: check.matchedSnippet ?? candidate.text,
          sourcePosition: idx,
        }),
      });
    });

    metrics.record({
      reviewsExtracted: mappedCandidates.length,
      reviewsValidated: verified.length,
    });

    return {
      pageUrl,
      pageType: 'REVIEW_PAGE',
      pageFingerprint: fingerprint,
      extractionMethod: 'STAGEHAND_EXTRACT',
      adapterVersion: adapter.adapterVersion,
      extractionVersion: EXTRACTION_VERSION,
      reviews: verified,
      invalidRecords: rejectedEvidence,
      usedFallback: true,
      tokensUsed: observeTokens + extractTokens,
    };
  }
}

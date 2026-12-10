import type { Marketplace } from '@producttruth/shared-contracts';
import type { Mem0WriterService } from './mem0.writer.js';
import type { MemoryCandidateRecord, MemoryPromotionService } from './memory-promotion.service.js';

export type ScrapingFailureCategory =
  | 'SELECTOR_NOT_FOUND'
  | 'DOM_CHANGED'
  | 'HYDRATION_TIMEOUT'
  | 'NAVIGATION_TIMEOUT'
  | 'EMPTY_REVIEW_PAGE'
  | 'PRODUCT_IDENTITY_MISMATCH'
  | 'UNEXPECTED_REDIRECT'
  | 'ACCESS_DENIED'
  | 'CAPTCHA_DETECTED'
  | 'RATE_LIMITED'
  | 'INVALID_EXTRACTION'
  | 'LLM_EXTRACTION_FAILURE'
  | 'BROWSER_STARTUP_FAILURE'
  | 'BROWSER_CLEANUP_FAILURE';

export class Mem0FailureManager {
  constructor(
    private readonly writer: Mem0WriterService,
    private readonly promotion: MemoryPromotionService,
  ) {}

  async recordDiagnosedFailure(params: {
    marketplace: Marketplace;
    pageType: string;
    category: ScrapingFailureCategory;
    rootCause: string;
    attemptedRemediation: string;
    evidence: string[];
    sourceRunId: string;
    failedSelector?: string;
    testCaseReference?: string;
  }): Promise<{ memoryId: string | null; candidate: MemoryCandidateRecord }> {
    const evidence = [
      ...params.evidence,
      ...(params.testCaseReference ? [`test:${params.testCaseReference}`] : []),
    ];

    const candidate = await this.promotion.registerCandidate({
      marketplace: params.marketplace,
      pageType: params.pageType,
      memoryType: 'failure',
      selector: params.failedSelector,
      strategyName: params.category,
      title: `${params.marketplace} failure [${params.category}]`,
      description: `Root cause: ${params.rootCause}. Remediation attempted: ${params.attemptedRemediation}`,
      evidence,
      sourceRunId: params.sourceRunId,
      confidence: 0.7,
    });

    const write = await this.writer.writeMemoryCandidate(
      {
        marketplace: params.marketplace,
        pageType: params.pageType,
        memoryType: 'failure',
        selector: params.failedSelector,
        strategyName: params.category,
        title: candidate.title,
        description: candidate.description,
        evidence,
        sourceRunId: params.sourceRunId,
        initialStatus: 'VERIFIED',
        confidence: 0.7,
      },
      { infer: false },
    );

    return { memoryId: write.memoryId, candidate };
  }

  async recordVerifiedRecovery(params: {
    marketplace: Marketplace;
    pageType: string;
    originalFailure: string;
    rootCause: string;
    correctedStrategy: string;
    correctedSelector?: string;
    fieldName?: string;
    testsUsed: string[];
    extractionVersion: string;
    sourceRunId: string;
  }): Promise<{ memoryId: string | null }> {
    const res = await this.writer.writeMemoryCandidate(
      {
        marketplace: params.marketplace,
        pageType: params.pageType,
        memoryType: 'recovery',
        fieldName: params.fieldName,
        selector: params.correctedSelector,
        strategyName: params.correctedStrategy,
        title: `Verified ${params.marketplace} recovery (${params.correctedStrategy})`,
        description: `Failure: ${params.originalFailure}. Root cause: ${params.rootCause}. Fix: ${params.correctedStrategy} verified by ${params.testsUsed.join(', ')}.`,
        evidence: params.testsUsed,
        sourceRunId: params.sourceRunId,
        initialStatus: 'VERIFIED',
        confidence: 0.85,
        extractionVersion: params.extractionVersion,
      },
      { infer: false },
    );

    return { memoryId: res.memoryId };
  }
}

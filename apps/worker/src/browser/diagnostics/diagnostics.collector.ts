import type { BrowserProviderKind } from '@producttruth/hermes-browser';
import {
  DIAGNOSTIC_STAGE_NAMES,
  type BrowserCleanupDiagnostics,
  type DiagnosticErrorDetail,
  type DiagnosticExecutionMode,
  type DiagnosticStageName,
  type DiagnosticStageRecord,
  type DiagnosticStageStatus,
  type MarketplaceDiagnosticResult,
  type PageClassificationEvidence,
} from './diagnostics.types.js';
import { redactSensitiveText, redactSensitiveUrl } from './diagnostics.redactor.js';

export class BrowserDiagnosticCollector {
  private readonly stages = new Map<DiagnosticStageName, DiagnosticStageRecord>();
  private readonly startedAt = new Date().toISOString();
  private readonly startEpochMs = Date.now();
  private completedAt: string | null = null;
  private pageClassification: PageClassificationEvidence | null = null;
  private finalLandedUrlRedacted: string | null = null;
  private finalPageTitle: string | null = null;
  private detectedMarketplace: string | null = null;
  private externalProductId: string | null = null;
  private reviewsExtractedCount = 0;
  private reviewsValidatedCount = 0;
  private rejectedReviewsCount = 0;
  private persistenceVerified = false;
  private browserSessionStatus = 'NOT_STARTED';
  private primaryError: DiagnosticErrorDetail | null = null;
  private cleanupDiagnostics: BrowserCleanupDiagnostics = {
    supervisor_stop_attempted: false,
    supervisor_stopped: false,
    browser_close_attempted: false,
    browser_closed: false,
    active_sessions_before_cleanup: 0,
    active_sessions_after_cleanup: 0,
    cleanup_errors: [],
    orphaned_process_count: null,
  };

  constructor(
    public readonly marketplace: 'amazon' | 'flipkart',
    public readonly executionMode: DiagnosticExecutionMode,
    public readonly browserProvider: BrowserProviderKind,
    public readonly requested: boolean,
    public readonly rawInputUrl?: string,
    public readonly retryCount = 0,
  ) {
    for (const stage of DIAGNOSTIC_STAGE_NAMES) {
      this.stages.set(stage, {
        stage,
        status: 'NOT_RUN',
        started_at: null,
        completed_at: null,
        duration_ms: 0,
        error_code: null,
        error_message: null,
      });
    }
  }

  async runStage<T>(
    stage: DiagnosticStageName,
    fn: () => Promise<T> | T,
    options?: {
      onSuccessDetails?: (value: T) => Record<string, unknown>;
      errorCode?: string;
    },
  ): Promise<T> {
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();
    try {
      const value = await fn();
      const completedAt = new Date().toISOString();
      this.stages.set(stage, {
        stage,
        status: 'PASSED',
        started_at: startedAt,
        completed_at: completedAt,
        duration_ms: Date.now() - startMs,
        error_code: null,
        error_message: null,
        ...(options?.onSuccessDetails ? { details: options.onSuccessDetails(value) } : {}),
      });
      return value;
    } catch (error) {
      const completedAt = new Date().toISOString();
      const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
      const code =
        options?.errorCode ??
        (error && typeof error === 'object' && 'errorCode' in error
          ? String((error as { errorCode: unknown }).errorCode)
          : stage.toUpperCase() + '_FAILED');

      this.stages.set(stage, {
        stage,
        status: 'FAILED',
        started_at: startedAt,
        completed_at: completedAt,
        duration_ms: Date.now() - startMs,
        error_code: code,
        error_message: message,
      });
      this.recordPrimaryError(stage, error);
      throw error;
    }
  }

  markStage(
    stage: DiagnosticStageName,
    status: DiagnosticStageStatus,
    params?: {
      startedAt?: string;
      completedAt?: string;
      durationMs?: number;
      errorCode?: string | null;
      errorMessage?: string | null;
      details?: Record<string, unknown>;
    },
  ): void {
    const now = new Date().toISOString();
    this.stages.set(stage, {
      stage,
      status,
      started_at: params?.startedAt ?? now,
      completed_at: params?.completedAt ?? now,
      duration_ms: params?.durationMs ?? 0,
      error_code: params?.errorCode ?? null,
      error_message: params?.errorMessage ? redactSensitiveText(params.errorMessage) : null,
      ...(params?.details ? { details: params.details } : {}),
    });
  }

  setLandingMetadata(landedUrl: string | null, pageTitle: string | null): void {
    this.finalLandedUrlRedacted = redactSensitiveUrl(landedUrl);
    this.finalPageTitle = pageTitle;
  }

  setIdentity(marketplace: string, externalProductId: string): void {
    this.detectedMarketplace = marketplace;
    this.externalProductId = externalProductId;
  }

  setPageClassification(classification: PageClassificationEvidence): void {
    this.pageClassification = classification;
  }

  setReviewCounts(extracted: number, validated: number, rejected: number): void {
    this.reviewsExtractedCount = extracted;
    this.reviewsValidatedCount = validated;
    this.rejectedReviewsCount = rejected;
  }

  setPersistenceVerified(verified: boolean): void {
    this.persistenceVerified = verified;
  }

  setBrowserSessionStatus(status: string): void {
    this.browserSessionStatus = status;
  }

  setCleanupDiagnostics(cleanup: BrowserCleanupDiagnostics): void {
    this.cleanupDiagnostics = cleanup;
  }

  recordPrimaryError(stage: DiagnosticStageName | 'unknown', error: unknown): void {
    if (this.primaryError) {
      return;
    }
    const errObj = error instanceof Error ? error : new Error(String(error));
    this.primaryError = {
      error_name: errObj.name || 'Error',
      error_message: redactSensitiveText(errObj.message),
      stack_trace: errObj.stack ? redactSensitiveText(errObj.stack) : null,
      failure_stage: stage,
      browser_provider: this.browserProvider,
      marketplace: this.marketplace,
      redacted_url: this.finalLandedUrlRedacted ?? redactSensitiveUrl(this.rawInputUrl),
      retry_count: this.retryCount,
      browser_session_status: this.browserSessionStatus,
    };
  }

  buildResult(persistenceUsed: boolean): MarketplaceDiagnosticResult {
    this.completedAt = new Date().toISOString();
    const stagesList = DIAGNOSTIC_STAGE_NAMES.map((s) => this.stages.get(s)!);

    if (!this.requested) {
      return {
        marketplace: this.marketplace,
        execution_mode: this.executionMode,
        status: 'NOT_RUN',
        verification_claim: 'UNVERIFIED',
        requested: false,
        redacted_input_url: null,
        final_landed_url_redacted: null,
        final_page_title: null,
        detected_marketplace: null,
        external_product_id: null,
        page_classification: null,
        reviews_extracted_count: 0,
        reviews_validated_count: 0,
        rejected_reviews_count: 0,
        persistence_verified: false,
        browser_provider: this.browserProvider,
        browser_session_status: 'NOT_STARTED',
        retry_count: this.retryCount,
        error: null,
        cleanup: this.cleanupDiagnostics,
        stages: stagesList,
        started_at: null,
        completed_at: null,
        duration_ms: 0,
      };
    }

    const blocked = this.pageClassification?.blocked === true;
    const anyFailed = stagesList.some((s) => s.status === 'FAILED');

    let status: MarketplaceDiagnosticResult['status'];
    let claim: MarketplaceDiagnosticResult['verification_claim'];

    if (blocked) {
      status = 'BLOCKED';
      claim = 'BLOCKED';
    } else if (anyFailed || this.primaryError) {
      status = 'FAILED';
      claim = 'FAILED';
    } else if (this.reviewsValidatedCount === 0) {
      if (this.pageClassification?.page_type === 'EMPTY_RESULTS') {
        status = 'PARTIAL';
        claim = 'PARTIAL';
      } else {
        status = 'UNVERIFIED';
        claim = 'UNVERIFIED';
      }
    } else if (persistenceUsed && !this.persistenceVerified) {
      status = 'FAILED';
      claim = 'FAILED';
    } else {
      status = 'PASSED';
      claim = this.executionMode === 'fixture' ? 'FIXTURE_VERIFIED' : 'LIVE_VERIFIED';
    }

    return {
      marketplace: this.marketplace,
      execution_mode: this.executionMode,
      status,
      verification_claim: claim,
      requested: true,
      redacted_input_url: redactSensitiveUrl(this.rawInputUrl),
      final_landed_url_redacted: this.finalLandedUrlRedacted,
      final_page_title: this.finalPageTitle,
      detected_marketplace: this.detectedMarketplace,
      external_product_id: this.externalProductId,
      page_classification: this.pageClassification,
      reviews_extracted_count: this.reviewsExtractedCount,
      reviews_validated_count: this.reviewsValidatedCount,
      rejected_reviews_count: this.rejectedReviewsCount,
      persistence_verified: this.persistenceVerified,
      browser_provider: this.browserProvider,
      browser_session_status: this.browserSessionStatus,
      retry_count: this.retryCount,
      error: this.primaryError,
      cleanup: this.cleanupDiagnostics,
      stages: stagesList,
      started_at: this.startedAt,
      completed_at: this.completedAt,
      duration_ms: Date.now() - this.startEpochMs,
    };
  }
}

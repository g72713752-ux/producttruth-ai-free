import type { BrowserProviderKind } from '@producttruth/hermes-browser';
import type { MarketplacePageType } from '../security/page.access-detector.js';

export const DIAGNOSTIC_STAGE_NAMES = [
  'url_validation',
  'browser_provider_initialization',
  'chromium_launch',
  'hermes_browser_initialization',
  'initial_navigation',
  'final_landed_url',
  'final_page_title',
  'marketplace_identity_detection',
  'product_identity_detection',
  'review_section_discovery',
  'review_page_navigation',
  'review_extraction',
  'schema_validation',
  'evidence_validation',
  'database_persistence',
  'browser_cleanup',
] as const;

export type DiagnosticStageName = (typeof DIAGNOSTIC_STAGE_NAMES)[number];

export type DiagnosticStageStatus = 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED' | 'NOT_RUN';

export type DiagnosticOverallStatus =
  'NOT_RUN' | 'PASSED' | 'FAILED' | 'BLOCKED' | 'PARTIAL' | 'UNVERIFIED';

export type DiagnosticVerificationClaim =
  'FIXTURE_VERIFIED' | 'LIVE_VERIFIED' | 'PARTIAL' | 'BLOCKED' | 'FAILED' | 'UNVERIFIED';

export type DiagnosticExecutionMode = 'fixture' | 'live';

export interface DiagnosticStageRecord {
  stage: DiagnosticStageName;
  status: DiagnosticStageStatus;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number;
  error_code: string | null;
  error_message: string | null;
  details?: Record<string, unknown>;
}

export interface PageClassificationEvidence {
  page_type: MarketplacePageType;
  blocked: boolean;
  http_status: number | null;
  landed_url_redacted: string | null;
  page_title: string | null;
  evidence: string[];
}

export interface DiagnosticErrorDetail {
  error_name: string;
  error_message: string;
  stack_trace: string | null;
  failure_stage: DiagnosticStageName | 'unknown';
  browser_provider: BrowserProviderKind;
  marketplace: 'amazon' | 'flipkart';
  redacted_url: string | null;
  retry_count: number;
  browser_session_status: string;
}

export interface BrowserCleanupDiagnostics {
  supervisor_stop_attempted: boolean;
  supervisor_stopped: boolean;
  browser_close_attempted: boolean;
  browser_closed: boolean;
  active_sessions_before_cleanup: number;
  active_sessions_after_cleanup: number;
  cleanup_errors: string[];
  orphaned_process_count: number | null;
}

export interface MarketplaceDiagnosticResult {
  marketplace: 'amazon' | 'flipkart';
  execution_mode: DiagnosticExecutionMode;
  status: DiagnosticOverallStatus;
  verification_claim: DiagnosticVerificationClaim;
  requested: boolean;
  redacted_input_url: string | null;
  final_landed_url_redacted: string | null;
  final_page_title: string | null;
  detected_marketplace: string | null;
  external_product_id: string | null;
  page_classification: PageClassificationEvidence | null;
  reviews_extracted_count: number;
  reviews_validated_count: number;
  rejected_reviews_count: number;
  persistence_verified: boolean;
  browser_provider: BrowserProviderKind;
  browser_session_status: string;
  retry_count: number;
  error: DiagnosticErrorDetail | null;
  cleanup: BrowserCleanupDiagnostics;
  stages: DiagnosticStageRecord[];
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number;
}

export interface BrowserDiagnosticsReport {
  report_version: '2.0.0';
  execution_mode: DiagnosticExecutionMode;
  browser_provider: BrowserProviderKind;
  review_limit: number;
  overall_status: DiagnosticOverallStatus;
  verification_claim: DiagnosticVerificationClaim;
  generated_at: string;
  amazon: MarketplaceDiagnosticResult;
  flipkart: MarketplaceDiagnosticResult;
}

export interface DiagnosticPersistenceHookResult {
  persistedCount: number;
  diagnosticRunId: string;
}

export interface RunDiagnosticsInput {
  mode: DiagnosticExecutionMode;
  runAmazon: boolean;
  runFlipkart: boolean;
  amazonTestUrl?: string;
  flipkartTestUrl?: string;
  reviewLimit: number;
  retryCount?: number;
  artifactsDir?: string;
  allowedFixtureOrigin?: string;
  persistenceHook?: (params: {
    marketplace: 'amazon' | 'flipkart';
    externalProductId: string;
    validatedReviewCount: number;
    executionMode: DiagnosticExecutionMode;
  }) => Promise<DiagnosticPersistenceHookResult>;
}

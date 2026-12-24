export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type TableDef<
  Row extends Record<string, unknown>,
  Insert extends Record<string, unknown> = Partial<Row>,
  Update extends Record<string, unknown> = Partial<Row>,
> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

export type ProfileRow = {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  default_marketplace: 'amazon' | 'flipkart';
  created_at: string;
  updated_at: string;
};

export type UserRoleRow = {
  id: string;
  user_id: string;
  role: 'user' | 'admin';
  assigned_by: string | null;
  created_at: string;
};

export type ProductRow = {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  description: string | null;
  image_url: string | null;
  created_at: string;
  updated_at: string;
};

export type ProductListingRow = {
  id: string;
  product_id: string;
  marketplace: 'amazon' | 'flipkart';
  external_product_id: string;
  canonical_url: string;
  country_code: string;
  currency: string | null;
  last_scraped_at: string | null;
  created_at: string;
};

export type AnalysisJobRow = {
  id: string;
  user_id: string;
  product_listing_id: string;
  status: string;
  progress: number;
  mode: 'standard' | 'sample' | 'byok';
  requested_review_limit: number;
  collected_review_count: number;
  qualified_review_count: number;
  rejected_review_count: number;
  error_code: string | null;
  error_message: string | null;
  idempotency_key: string;
  pipeline_version: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
};

export type ScrapingJobRow = {
  id: string;
  analysis_job_id: string;
  product_listing_id: string;
  user_id: string;
  provider: string;
  mode: string;
  status: string;
  requested_limit: number;
  idempotency_key: string;
  browser_provider?: string | null;
  current_page_number?: number;
  failed_review_count?: number;
  blocked_reason?: string | null;
  stagehand_version?: string | null;
  created_at: string;
  updated_at: string;
};

export type BrowserSessionRow = {
  id: string;
  scraping_job_id: string;
  browser_provider: 'local' | 'cdp' | 'browserbase' | 'browser-use' | 'firecrawl' | 'mock';
  provider_session_id: string | null;
  state:
    | 'CREATED'
    | 'STARTING'
    | 'READY'
    | 'NAVIGATING'
    | 'EXTRACTING'
    | 'CLOSING'
    | 'CLOSED'
    | 'FAILED'
    | 'EXPIRED';
  started_at: string;
  last_active_at: string;
  closed_at: string | null;
  failure_reason: string | null;
  created_at: string;
};

export type BrowserRunRow = {
  id: string;
  scraping_job_id: string;
  browser_session_id: string | null;
  marketplace: string;
  adapter_version: string;
  extraction_version: string;
  status: string;
  pages_processed: number;
  reviews_extracted: number;
  reviews_validated: number;
  browser_startup_ms: number;
  navigation_ms: number;
  extract_ms: number;
  observe_ms: number;
  model_tokens_total: number;
  blocked_reason: string | null;
  created_at: string;
};

export type BrowserEventRow = {
  id: string;
  browser_session_id: string;
  scraping_job_id: string;
  event_type: string;
  page_url: string | null;
  details: Json;
  created_at: string;
};

export type ScrapingPageCheckpointRow = {
  id: string;
  scraping_job_id: string;
  marketplace: string;
  page_number: number;
  page_url: string;
  next_page_url: string | null;
  page_fingerprint: string;
  reviews_collected: number;
  page_status: 'COMPLETED' | 'EMPTY' | 'BLOCKED' | 'FAILED';
  last_processed_at: string;
  created_at: string;
};

export type ReviewExtractionAttemptRow = {
  id: string;
  scraping_job_id: string;
  page_number: number;
  extraction_method: 'DOM_SELECTOR' | 'STAGEHAND_OBSERVE_EXTRACT' | 'STAGEHAND_EXTRACT';
  used_fallback: boolean;
  raw_candidate_count: number;
  valid_candidate_count: number;
  rejected_candidate_count: number;
  tokens_used: number;
  duration_ms: number;
  error_code: string | null;
  created_at: string;
};

export type ScrapingRunRow = {
  id: string;
  scraping_job_id: string;
  provider: string;
  actor_id: string;
  actor_run_id: string;
  dataset_id: string | null;
  actor_status: string;
  attempt_number: number;
  started_at: string;
  finished_at: string | null;
  estimated_cost: number | null;
  actual_cost: number | null;
  currency: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
};

export type WebhookEventRow = {
  id: string;
  provider: string;
  event_id: string;
  event_type: string;
  actor_run_id: string | null;
  payload: Json;
  signature_valid: boolean;
  processed: boolean;
  processed_at: string | null;
  error_message: string | null;
  received_at: string;
};

export type RawDatasetFileRow = {
  id: string;
  scraping_run_id: string | null;
  product_listing_id: string;
  storage_bucket: string;
  storage_path: string;
  record_count: number;
  byte_size: number;
  sha256: string;
  provider: string;
  actor_id: string | null;
  actor_version: string | null;
  normalization_version: string;
  is_sample: boolean;
  created_at: string;
};

export type ReviewRow = {
  id: string;
  product_listing_id: string;
  source_review_id: string | null;
  rating: number | null;
  rating_scale: number | null;
  title: string | null;
  review_text: string | null;
  review_date: string | null;
  verified_purchase: boolean | null;
  helpful_votes: number | null;
  variant: string | null;
  source_url: string | null;
  content_hash: string;
  raw_dataset_file_id: string | null;
  is_sample: boolean;
  scraped_at: string;
  created_at: string;
};

export type ReviewQualityCheckRow = {
  id: string;
  review_id: string;
  analysis_job_id: string;
  classification: string;
  quality_score: number;
  reason_codes: string[];
  signals: Json;
  created_at: string;
};

export type ReviewAnalysisRow = {
  id: string;
  review_id: string;
  analysis_job_id: string;
  sentiment_label: string;
  positive_prob: number;
  neutral_prob: number;
  negative_prob: number;
  confidence: number;
  provider_id: string;
  model: string;
  prompt_version: string;
  analysis_version: string;
  analyzed_at: string;
};

export type ReviewAspectRow = {
  id: string;
  review_id: string;
  review_analysis_id: string;
  normalized_aspect: string;
  original_wording: string;
  sentiment_label: string;
  evidence_snippet: string;
  confidence: number;
  created_at: string;
};

export type ProductAspectSummaryRow = {
  id: string;
  product_id: string;
  analysis_job_id: string;
  aspect_name: string;
  positive_count: number;
  negative_count: number;
  neutral_count: number;
  mixed_count: number;
  total_mentions: number;
  aspect_score: number;
  confidence: number;
  uncertainty_note: string | null;
  created_at: string;
};

export type ProductInsightRow = {
  id: string;
  product_id: string;
  analysis_job_id: string;
  insight_type: 'STRENGTH' | 'WEAKNESS' | 'TREND' | 'SUSPICIOUS_ACTIVITY' | 'RECOMMENDATION';
  title: string;
  summary: string;
  aspect: string | null;
  sentiment: string | null;
  review_ids: string[];
  evidence_snippets: string[];
  suspicion_level: string | null;
  analysis_version: string;
  created_at: string;
};

export type TruthScoreRow = {
  id: string;
  product_id: string;
  analysis_job_id: string;
  score_version: string;
  truth_score: number | null;
  confidence_score: number;
  eligibility: 'INELIGIBLE' | 'PRELIMINARY' | 'ELIGIBLE';
  warning_level: 'NONE' | 'LOW_VOLUME' | 'INSUFFICIENT_EVIDENCE';
  customer_experience_score: number | null;
  aspect_satisfaction_score: number | null;
  experience_consistency_score: number | null;
  recent_experience_score: number | null;
  review_evidence_quality_score: number | null;
  available_components: string[];
  qualified_review_count: number;
  recent_window_days: number;
  dataset_version: string;
  analysis_version: string;
  calculated_at: string;
};

export type ScoreSnapshotRow = {
  id: string;
  product_id: string;
  truth_score_id: string;
  score_version: string;
  truth_score: number | null;
  confidence_score: number;
  components: Json;
  qualified_review_count: number;
  dataset_version: string;
  analysis_version: string;
  recorded_at: string;
};

export type SavedProductRow = {
  id: string;
  user_id: string;
  product_id: string;
  notes: string | null;
  created_at: string;
};

export type ProductComparisonRow = {
  id: string;
  user_id: string;
  title: string;
  product_ids: string[];
  compatibility_status: 'COMPATIBLE' | 'WARNING' | 'INCOMPATIBLE';
  compatibility_warning: string | null;
  summary: Json;
  created_at: string;
};

export type AssistantConversationRow = {
  id: string;
  user_id: string;
  product_ids: string[];
  title: string;
  created_at: string;
  updated_at: string;
};

export type AssistantMessageRow = {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  citations: Json;
  insufficient_evidence: boolean;
  model_metadata: Json | null;
  created_at: string;
};

export type DatasetRow = {
  id: string;
  user_id: string | null;
  name: string;
  description: string | null;
  marketplace: 'amazon' | 'flipkart';
  mode: 'sample' | 'live' | 'byok';
  is_sample: boolean;
  review_count: number;
  storage_bucket: string | null;
  storage_path: string | null;
  status: string;
  created_at: string;
};

export type DataLabUsageRow = {
  id: string;
  user_id: string;
  usage_date: string;
  products_scraped_today: number;
  reviews_scraped_today: number;
  active_concurrent_jobs: number;
  updated_at: string;
};

export type UsageLedgerRow = {
  id: string;
  user_id: string | null;
  analysis_job_id: string | null;
  scraping_run_id: string | null;
  provider: string;
  resource_type: string;
  units: number;
  estimated_cost_usd: number | null;
  actual_cost_usd: number | null;
  currency: string;
  metadata: Json;
  created_at: string;
};

export type ApiCredentialRow = {
  id: string;
  user_id: string;
  provider: 'apify';
  encrypted_credential: string;
  key_iv: string;
  key_tag: string;
  masked_hint: string;
  consent_granted_at: string;
  last_used_at: string | null;
  created_at: string;
};

export type SystemSettingRow = {
  key: string;
  value_json: Json;
  description: string | null;
  updated_by: string | null;
  updated_at: string;
};

export type ProviderConfigRow = {
  id: string;
  provider_type: 'scraping' | 'ai';
  provider_name: string;
  enabled: boolean;
  config_json: Json;
  updated_by: string | null;
  updated_at: string;
};

export type AuditLogRow = {
  id: string;
  actor_user_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Json;
  ip_address: string | null;
  created_at: string;
};

export type ScrapingMemoryCandidateRow = {
  id: string;
  marketplace: 'amazon' | 'flipkart';
  page_type: string;
  memory_type:
    'selector' | 'extraction_strategy' | 'failure' | 'recovery' | 'page_structure' | 'performance';
  field_name: string | null;
  selector: string | null;
  strategy_name: string | null;
  title: string;
  description: string;
  evidence_json: Json;
  source_run_id: string;
  confidence: number;
  verification_status: 'UNVERIFIED' | 'CANDIDATE' | 'TESTED' | 'VERIFIED' | 'ACTIVE' | 'REJECTED';
  success_count: number;
  failure_count: number;
  mem0_memory_id: string | null;
  fingerprint: string;
  rejected_reason: string | null;
  last_verified_at: string | null;
  promoted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ScrapingMemoryEventRow = {
  id: string;
  candidate_id: string | null;
  mem0_memory_id: string | null;
  marketplace: string;
  page_type: string | null;
  event_type: string;
  source_run_id: string | null;
  latency_ms: number;
  success: boolean;
  details_json: Json;
  created_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: TableDef<ProfileRow>;
      user_roles: TableDef<UserRoleRow>;
      products: TableDef<ProductRow>;
      product_listings: TableDef<ProductListingRow>;
      analysis_jobs: TableDef<AnalysisJobRow>;
      scraping_jobs: TableDef<ScrapingJobRow>;
      scraping_runs: TableDef<ScrapingRunRow>;
      browser_sessions: TableDef<BrowserSessionRow>;
      browser_runs: TableDef<BrowserRunRow>;
      browser_events: TableDef<BrowserEventRow>;
      scraping_page_checkpoints: TableDef<ScrapingPageCheckpointRow>;
      review_extraction_attempts: TableDef<ReviewExtractionAttemptRow>;
      webhook_events: TableDef<WebhookEventRow>;
      raw_dataset_files: TableDef<RawDatasetFileRow>;
      reviews: TableDef<ReviewRow>;
      review_quality_checks: TableDef<ReviewQualityCheckRow>;
      review_analyses: TableDef<ReviewAnalysisRow>;
      review_aspects: TableDef<ReviewAspectRow>;
      product_aspect_summaries: TableDef<ProductAspectSummaryRow>;
      product_insights: TableDef<ProductInsightRow>;
      truth_scores: TableDef<TruthScoreRow>;
      score_snapshots: TableDef<ScoreSnapshotRow>;
      saved_products: TableDef<SavedProductRow>;
      product_comparisons: TableDef<ProductComparisonRow>;
      assistant_conversations: TableDef<AssistantConversationRow>;
      assistant_messages: TableDef<AssistantMessageRow>;
      datasets: TableDef<DatasetRow>;
      data_lab_usage: TableDef<DataLabUsageRow>;
      usage_ledger: TableDef<UsageLedgerRow>;
      api_credentials: TableDef<ApiCredentialRow>;
      system_settings: TableDef<SystemSettingRow>;
      provider_configs: TableDef<ProviderConfigRow>;
      audit_logs: TableDef<AuditLogRow>;
      scraping_memory_candidates: TableDef<ScrapingMemoryCandidateRow>;
      scraping_memory_events: TableDef<ScrapingMemoryEventRow>;
    };
    Views: Record<string, never>;
    Functions: {
      is_admin: {
        Args: { check_user_id?: string };
        Returns: boolean;
      };
      upsert_reviews_idempotently: {
        Args: { p_product_listing_id: string; p_rows: Json };
        Returns: {
          candidate_id: string;
          review_id: string;
          inserted: boolean;
        }[];
      };
      record_live_usage: {
        Args: {
          p_user_id: string;
          p_analysis_job_id: string;
          p_provider: string;
          p_reviews_count: number;
          p_estimated_cost_usd: number;
          p_actual_cost_usd: number | null;
          p_usage_date: string;
        };
        Returns: boolean;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

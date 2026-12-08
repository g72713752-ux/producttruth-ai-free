-- ProductTruth AI — Initial PostgreSQL Schema
-- Single source of truth migration for Supabase PostgreSQL

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- Helper functions for updated_at triggers
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. IDENTITY
-- ============================================================================
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT NULL,
  avatar_url TEXT NULL,
  default_marketplace TEXT NOT NULL DEFAULT 'amazon' CHECK (default_marketplace IN ('amazon', 'flipkart')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
  assigned_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, role)
);

CREATE INDEX idx_user_roles_user_id ON public.user_roles(user_id);

-- Auto-create profile and default 'user' role on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NEW.raw_user_meta_data->>'full_name', NULL)
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 2. PRODUCT CATALOG
-- ============================================================================
CREATE TABLE public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  brand TEXT NULL,
  category TEXT NULL,
  description TEXT NULL,
  image_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.product_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  marketplace TEXT NOT NULL CHECK (marketplace IN ('amazon', 'flipkart')),
  external_product_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  country_code TEXT NOT NULL,
  currency TEXT NULL,
  last_scraped_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (marketplace, country_code, external_product_id)
);

CREATE INDEX idx_product_listings_product_id ON public.product_listings(product_id);

CREATE TABLE public.product_category_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  marketplace TEXT NOT NULL,
  raw_category TEXT NOT NULL,
  normalized_category TEXT NOT NULL,
  confidence NUMERIC(5,4) NOT NULL DEFAULT 1.0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, marketplace, raw_category)
);

-- ============================================================================
-- 3. COLLECTION
-- ============================================================================
CREATE TABLE public.analysis_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_listing_id UUID NOT NULL REFERENCES public.product_listings(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN (
      'QUEUED', 'VALIDATING', 'SCRAPING', 'INGESTING', 'NORMALIZING',
      'DEDUPLICATING', 'ANALYZING', 'SCORING', 'COMPLETED', 'PARTIAL',
      'FAILED', 'CANCELLED'
    )
  ),
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  mode TEXT NOT NULL DEFAULT 'standard' CHECK (mode IN ('standard', 'sample', 'byok')),
  requested_review_limit INTEGER NOT NULL CHECK (requested_review_limit > 0),
  collected_review_count INTEGER NOT NULL DEFAULT 0,
  qualified_review_count INTEGER NOT NULL DEFAULT 0,
  rejected_review_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NULL,
  error_message TEXT NULL,
  idempotency_key TEXT NOT NULL,
  pipeline_version TEXT NOT NULL DEFAULT 'v1.0.0',
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX idx_analysis_jobs_user_created ON public.analysis_jobs(user_id, created_at DESC);
CREATE INDEX idx_analysis_jobs_status ON public.analysis_jobs(status);

CREATE TABLE public.scraping_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  product_listing_id UUID NOT NULL REFERENCES public.product_listings(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'standard',
  status TEXT NOT NULL DEFAULT 'QUEUED',
  requested_limit INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_scraping_jobs_updated_at
  BEFORE UPDATE ON public.scraping_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.scraping_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_run_id TEXT NOT NULL,
  dataset_id TEXT NULL,
  actor_status TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NULL,
  estimated_cost NUMERIC(12,6) NULL,
  actual_cost NUMERIC(12,6) NULL,
  currency TEXT NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, actor_run_id)
);

CREATE INDEX idx_scraping_runs_job ON public.scraping_runs(scraping_job_id);

CREATE TABLE public.webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_run_id TEXT NULL,
  payload JSONB NOT NULL,
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  processed BOOLEAN NOT NULL DEFAULT FALSE,
  processed_at TIMESTAMPTZ NULL,
  error_message TEXT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_id)
);

CREATE TABLE public.raw_dataset_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_run_id UUID NULL REFERENCES public.scraping_runs(id) ON DELETE SET NULL,
  product_listing_id UUID NOT NULL REFERENCES public.product_listings(id) ON DELETE CASCADE,
  storage_bucket TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  byte_size BIGINT NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  provider TEXT NOT NULL,
  actor_id TEXT NULL,
  actor_version TEXT NULL,
  normalization_version TEXT NOT NULL DEFAULT 'v1.0.0',
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 4. REVIEWS
-- ============================================================================
CREATE TABLE public.reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_listing_id UUID NOT NULL REFERENCES public.product_listings(id) ON DELETE CASCADE,
  source_review_id TEXT NULL,
  rating NUMERIC(4,2) NULL,
  rating_scale NUMERIC(4,2) NULL DEFAULT 5,
  title TEXT NULL,
  review_text TEXT NULL,
  review_date TIMESTAMPTZ NULL,
  verified_purchase BOOLEAN NULL,
  helpful_votes INTEGER NULL,
  variant TEXT NULL,
  source_url TEXT NULL,
  content_hash TEXT NOT NULL,
  raw_dataset_file_id UUID NULL REFERENCES public.raw_dataset_files(id) ON DELETE SET NULL,
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  scraped_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_reviews_source_identity
  ON public.reviews(product_listing_id, source_review_id)
  WHERE source_review_id IS NOT NULL;

CREATE INDEX idx_reviews_listing_hash ON public.reviews(product_listing_id, content_hash);
CREATE INDEX idx_reviews_listing_date ON public.reviews(product_listing_id, review_date DESC);

CREATE TABLE public.review_quality_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.reviews(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  classification TEXT NOT NULL CHECK (
    classification IN (
      'QUALIFIED', 'LOW_INFORMATION', 'DUPLICATE', 'INVALID',
      'SUSPICIOUS_PATTERN', 'UNCERTAIN'
    )
  ),
  quality_score NUMERIC(5,2) NOT NULL,
  reason_codes TEXT[] NOT NULL DEFAULT '{}',
  signals JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (review_id, analysis_job_id)
);

CREATE TABLE public.review_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.reviews(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  sentiment_label TEXT NOT NULL CHECK (
    sentiment_label IN ('POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED', 'UNCERTAIN')
  ),
  positive_prob NUMERIC(5,4) NOT NULL,
  neutral_prob NUMERIC(5,4) NOT NULL,
  negative_prob NUMERIC(5,4) NOT NULL,
  confidence NUMERIC(5,4) NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  analysis_version TEXT NOT NULL DEFAULT 'v1.0.0',
  analyzed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (review_id, analysis_job_id)
);

CREATE TABLE public.review_aspects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.reviews(id) ON DELETE CASCADE,
  review_analysis_id UUID NOT NULL REFERENCES public.review_analyses(id) ON DELETE CASCADE,
  normalized_aspect TEXT NOT NULL,
  original_wording TEXT NOT NULL,
  sentiment_label TEXT NOT NULL CHECK (
    sentiment_label IN ('POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED', 'UNCERTAIN')
  ),
  evidence_snippet TEXT NOT NULL,
  confidence NUMERIC(5,4) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_aspects_review_id ON public.review_aspects(review_id);

CREATE TABLE public.review_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.reviews(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  flag_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH')),
  explanation TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 5. PRODUCT INTELLIGENCE
-- ============================================================================
CREATE TABLE public.product_aspect_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  aspect_name TEXT NOT NULL,
  positive_count INTEGER NOT NULL DEFAULT 0,
  negative_count INTEGER NOT NULL DEFAULT 0,
  neutral_count INTEGER NOT NULL DEFAULT 0,
  mixed_count INTEGER NOT NULL DEFAULT 0,
  total_mentions INTEGER NOT NULL DEFAULT 0,
  aspect_score NUMERIC(5,2) NOT NULL,
  confidence NUMERIC(5,4) NOT NULL,
  uncertainty_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, analysis_job_id, aspect_name)
);

CREATE TABLE public.product_insights (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  insight_type TEXT NOT NULL CHECK (
    insight_type IN ('STRENGTH', 'WEAKNESS', 'TREND', 'SUSPICIOUS_ACTIVITY', 'RECOMMENDATION')
  ),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  aspect TEXT NULL,
  sentiment TEXT NULL,
  review_ids UUID[] NOT NULL DEFAULT '{}',
  evidence_snippets TEXT[] NOT NULL DEFAULT '{}',
  suspicion_level TEXT NULL CHECK (
    suspicion_level IS NULL OR suspicion_level IN (
      'LOW_SUSPICION', 'MODERATE_SUSPICION', 'HIGH_SUSPICION', 'INSUFFICIENT_EVIDENCE'
    )
  ),
  analysis_version TEXT NOT NULL DEFAULT 'v1.0.0',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.truth_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  analysis_job_id UUID NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  score_version TEXT NOT NULL DEFAULT 'v1.0.0',
  truth_score NUMERIC(5,2) NULL,
  confidence_score NUMERIC(5,2) NOT NULL,
  eligibility TEXT NOT NULL CHECK (eligibility IN ('INELIGIBLE', 'PRELIMINARY', 'ELIGIBLE')),
  warning_level TEXT NOT NULL CHECK (warning_level IN ('NONE', 'LOW_VOLUME', 'INSUFFICIENT_EVIDENCE')),
  customer_experience_score NUMERIC(5,2) NULL,
  aspect_satisfaction_score NUMERIC(5,2) NULL,
  experience_consistency_score NUMERIC(5,2) NULL,
  recent_experience_score NUMERIC(5,2) NULL,
  review_evidence_quality_score NUMERIC(5,2) NULL,
  available_components TEXT[] NOT NULL DEFAULT '{}',
  qualified_review_count INTEGER NOT NULL,
  recent_window_days INTEGER NOT NULL DEFAULT 90,
  dataset_version TEXT NOT NULL,
  analysis_version TEXT NOT NULL DEFAULT 'v1.0.0',
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, analysis_job_id)
);

CREATE TABLE public.score_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  truth_score_id UUID NOT NULL REFERENCES public.truth_scores(id) ON DELETE CASCADE,
  score_version TEXT NOT NULL,
  truth_score NUMERIC(5,2) NULL,
  confidence_score NUMERIC(5,2) NOT NULL,
  components JSONB NOT NULL,
  qualified_review_count INTEGER NOT NULL,
  dataset_version TEXT NOT NULL,
  analysis_version TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 6. USER FUNCTIONALITY
-- ============================================================================
CREATE TABLE public.saved_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, product_id)
);

CREATE TABLE public.product_comparisons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  product_ids UUID[] NOT NULL,
  compatibility_status TEXT NOT NULL CHECK (compatibility_status IN ('COMPATIBLE', 'WARNING', 'INCOMPATIBLE')),
  compatibility_warning TEXT NULL,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.assistant_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_ids UUID[] NOT NULL DEFAULT '{}',
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_assistant_conversations_updated_at
  BEFORE UPDATE ON public.assistant_conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.assistant_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.assistant_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  insufficient_evidence BOOLEAN NOT NULL DEFAULT FALSE,
  model_metadata JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 7. DATA LAB
-- ============================================================================
CREATE TABLE public.datasets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NULL,
  marketplace TEXT NOT NULL CHECK (marketplace IN ('amazon', 'flipkart')),
  mode TEXT NOT NULL CHECK (mode IN ('sample', 'live', 'byok')),
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  review_count INTEGER NOT NULL DEFAULT 0,
  storage_bucket TEXT NULL,
  storage_path TEXT NULL,
  status TEXT NOT NULL DEFAULT 'READY',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.data_lab_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL DEFAULT CURRENT_DATE,
  products_scraped_today INTEGER NOT NULL DEFAULT 0,
  reviews_scraped_today INTEGER NOT NULL DEFAULT 0,
  active_concurrent_jobs INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, usage_date)
);

CREATE TABLE public.usage_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  analysis_job_id UUID NULL REFERENCES public.analysis_jobs(id) ON DELETE SET NULL,
  scraping_run_id UUID NULL REFERENCES public.scraping_runs(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(12,6) NULL,
  actual_cost_usd NUMERIC(12,6) NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.api_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('apify')),
  encrypted_credential TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  masked_hint TEXT NOT NULL,
  consent_granted_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, provider)
);

-- ============================================================================
-- 8. ADMINISTRATION
-- ============================================================================
CREATE TABLE public.provider_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_type TEXT NOT NULL CHECK (provider_type IN ('scraping', 'ai')),
  provider_name TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider_type, provider_name)
);

CREATE TABLE public.system_settings (
  key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  description TEXT NULL,
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_created ON public.audit_logs(created_at DESC);

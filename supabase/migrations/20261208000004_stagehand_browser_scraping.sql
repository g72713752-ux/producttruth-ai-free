-- ProductTruth AI — Stagehand Browser Scraping Migration (Forward Additive)
-- Preserves all historical analysis_jobs, scraping_jobs, reviews, and truth_scores records.

ALTER TABLE public.scraping_jobs
  ADD COLUMN IF NOT EXISTS browser_provider TEXT NULL,
  ADD COLUMN IF NOT EXISTS current_page_number INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failed_review_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS blocked_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS stagehand_version TEXT NULL;

CREATE TABLE public.browser_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  browser_provider TEXT NOT NULL CHECK (browser_provider IN ('local', 'browserbase')),
  provider_session_id TEXT NULL,
  state TEXT NOT NULL CHECK (
    state IN (
      'CREATED', 'STARTING', 'READY', 'NAVIGATING', 'EXTRACTING',
      'CLOSING', 'CLOSED', 'FAILED', 'EXPIRED'
    )
  ),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ NULL,
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_browser_sessions_job_id ON public.browser_sessions(scraping_job_id);
CREATE INDEX idx_browser_sessions_state ON public.browser_sessions(state);

CREATE TABLE public.browser_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  browser_session_id UUID NULL REFERENCES public.browser_sessions(id) ON DELETE SET NULL,
  marketplace TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  extraction_version TEXT NOT NULL,
  status TEXT NOT NULL,
  pages_processed INTEGER NOT NULL DEFAULT 0,
  reviews_extracted INTEGER NOT NULL DEFAULT 0,
  reviews_validated INTEGER NOT NULL DEFAULT 0,
  browser_startup_ms INTEGER NOT NULL DEFAULT 0,
  navigation_ms INTEGER NOT NULL DEFAULT 0,
  extract_ms INTEGER NOT NULL DEFAULT 0,
  observe_ms INTEGER NOT NULL DEFAULT 0,
  model_tokens_total INTEGER NOT NULL DEFAULT 0,
  blocked_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_browser_runs_job_id ON public.browser_runs(scraping_job_id);

CREATE TABLE public.browser_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  browser_session_id UUID NOT NULL REFERENCES public.browser_sessions(id) ON DELETE CASCADE,
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  page_url TEXT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_browser_events_session_id ON public.browser_events(browser_session_id);
CREATE INDEX idx_browser_events_job_id ON public.browser_events(scraping_job_id);

CREATE TABLE public.scraping_page_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  marketplace TEXT NOT NULL,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  page_url TEXT NOT NULL,
  next_page_url TEXT NULL,
  page_fingerprint TEXT NOT NULL,
  reviews_collected INTEGER NOT NULL DEFAULT 0,
  page_status TEXT NOT NULL CHECK (page_status IN ('COMPLETED', 'EMPTY', 'BLOCKED', 'FAILED')),
  last_processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scraping_job_id, page_number)
);

CREATE INDEX idx_scraping_page_checkpoints_job_id
  ON public.scraping_page_checkpoints(scraping_job_id, page_number);

CREATE TABLE public.review_extraction_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scraping_job_id UUID NOT NULL REFERENCES public.scraping_jobs(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  extraction_method TEXT NOT NULL CHECK (
    extraction_method IN ('DOM_SELECTOR', 'STAGEHAND_OBSERVE_EXTRACT', 'STAGEHAND_EXTRACT')
  ),
  used_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  raw_candidate_count INTEGER NOT NULL DEFAULT 0,
  valid_candidate_count INTEGER NOT NULL DEFAULT 0,
  rejected_candidate_count INTEGER NOT NULL DEFAULT 0,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_extraction_attempts_job_id
  ON public.review_extraction_attempts(scraping_job_id, page_number);

-- Enable Row Level Security on all new browser collection tables
ALTER TABLE public.browser_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraping_page_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_extraction_attempts ENABLE ROW LEVEL SECURITY;

-- Operational read access restricted to admins (never expose provider_session_id to regular users)
CREATE POLICY "browser_sessions_admin_only" ON public.browser_sessions
  FOR SELECT USING (public.is_admin());

CREATE POLICY "browser_runs_admin_only" ON public.browser_runs
  FOR SELECT USING (public.is_admin());

CREATE POLICY "browser_events_admin_only" ON public.browser_events
  FOR SELECT USING (public.is_admin());

CREATE POLICY "scraping_page_checkpoints_admin_only" ON public.scraping_page_checkpoints
  FOR SELECT USING (public.is_admin());

CREATE POLICY "review_extraction_attempts_admin_only" ON public.review_extraction_attempts
  FOR SELECT USING (public.is_admin());

REVOKE ALL ON public.browser_sessions, public.browser_runs, public.browser_events,
  public.scraping_page_checkpoints, public.review_extraction_attempts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.browser_sessions, public.browser_runs,
  public.browser_events, public.scraping_page_checkpoints, public.review_extraction_attempts TO authenticated;
GRANT ALL ON public.browser_sessions, public.browser_runs, public.browser_events,
  public.scraping_page_checkpoints, public.review_extraction_attempts TO service_role;

INSERT INTO public.provider_configs (provider_type, provider_name, enabled, config_json)
VALUES
  ('scraping', 'stagehand', TRUE, '{"browserProvider": "local", "stagehandVersion": "4.5.0"}'::jsonb)
ON CONFLICT (provider_type, provider_name) DO NOTHING;

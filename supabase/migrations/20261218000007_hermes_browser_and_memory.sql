-- ProductTruth AI — Hermes Browser Automation & Persistent Memory Migration (Additive)
-- Preserves all historical Stagehand rows and existing tables/policies cleanly.

ALTER TABLE public.browser_sessions
  DROP CONSTRAINT IF EXISTS browser_sessions_browser_provider_check;

ALTER TABLE public.browser_sessions
  ADD CONSTRAINT browser_sessions_browser_provider_check
  CHECK (browser_provider IN ('local', 'cdp', 'browserbase', 'browser-use', 'firecrawl', 'mock'));

ALTER TABLE public.review_extraction_attempts
  DROP CONSTRAINT IF EXISTS review_extraction_attempts_extraction_method_check;

ALTER TABLE public.review_extraction_attempts
  ADD CONSTRAINT review_extraction_attempts_extraction_method_check
  CHECK (
    extraction_method IN (
      'DOM_SELECTOR',
      'HERMES_BROWSER_EXEC',
      'ADAPTIVE_AI_EXTRACT',
      'STAGEHAND_OBSERVE_EXTRACT',
      'STAGEHAND_EXTRACT'
    )
  );

INSERT INTO public.provider_configs (provider_type, provider_name, enabled, config_json)
VALUES
  (
    'scraping',
    'hermes-browser',
    TRUE,
    '{"browserProvider": "local", "engine": "playwright-cdp-supervisor"}'::jsonb
  )
ON CONFLICT (provider_type, provider_name) DO UPDATE
  SET enabled = EXCLUDED.enabled,
      config_json = EXCLUDED.config_json,
      updated_at = NOW();

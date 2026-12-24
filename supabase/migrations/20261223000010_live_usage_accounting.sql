-- ProductTruth AI — Atomic Live Usage Accounting (Race-Safe)
-- Makes daily quota increments and scraping_reviews ledger deduplication atomic.

-- Clean up any duplicate scraping_reviews ledger rows left by the old check-then-insert path.
WITH ranked AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY analysis_job_id, resource_type
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM public.usage_ledger
  WHERE analysis_job_id IS NOT NULL
    AND resource_type = 'scraping_reviews'
)
DELETE FROM public.usage_ledger ul
USING ranked
WHERE ul.id = ranked.id
  AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_ledger_scraping_job_unique
  ON public.usage_ledger(analysis_job_id, resource_type)
  WHERE analysis_job_id IS NOT NULL AND resource_type = 'scraping_reviews';

CREATE OR REPLACE FUNCTION public.record_live_usage(
  p_user_id UUID,
  p_analysis_job_id UUID,
  p_provider TEXT,
  p_reviews_count INTEGER,
  p_estimated_cost_usd NUMERIC,
  p_actual_cost_usd NUMERIC,
  p_usage_date DATE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ledger_id UUID;
  v_reviews INTEGER := GREATEST(0, COALESCE(p_reviews_count, 0));
BEGIN
  -- Deduplicate per analysis job atomically; a conflicting job does not increment usage.
  INSERT INTO public.usage_ledger (
    id,
    user_id,
    analysis_job_id,
    scraping_run_id,
    provider,
    resource_type,
    units,
    estimated_cost_usd,
    actual_cost_usd,
    currency,
    metadata,
    created_at
  )
  VALUES (
    gen_random_uuid(),
    p_user_id,
    p_analysis_job_id,
    NULL,
    p_provider,
    'scraping_reviews',
    v_reviews,
    p_estimated_cost_usd,
    p_actual_cost_usd,
    'USD',
    '{}'::jsonb,
    NOW()
  )
  ON CONFLICT (analysis_job_id, resource_type)
  WHERE analysis_job_id IS NOT NULL AND resource_type = 'scraping_reviews'
  DO NOTHING
  RETURNING id INTO v_ledger_id;

  IF v_ledger_id IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Atomic increment/insert avoids lost updates under concurrent completions.
  INSERT INTO public.data_lab_usage (
    id,
    user_id,
    usage_date,
    products_scraped_today,
    reviews_scraped_today,
    active_concurrent_jobs,
    updated_at
  )
  VALUES (
    gen_random_uuid(),
    p_user_id,
    p_usage_date,
    1,
    v_reviews,
    0,
    NOW()
  )
  ON CONFLICT (user_id, usage_date)
  DO UPDATE SET
    products_scraped_today = public.data_lab_usage.products_scraped_today + 1,
    reviews_scraped_today = public.data_lab_usage.reviews_scraped_today + v_reviews,
    updated_at = NOW();

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.record_live_usage(UUID, UUID, TEXT, INTEGER, NUMERIC, NUMERIC, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_live_usage(UUID, UUID, TEXT, INTEGER, NUMERIC, NUMERIC, DATE)
  TO service_role;

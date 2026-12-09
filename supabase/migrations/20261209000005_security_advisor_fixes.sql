-- ProductTruth AI — Supabase Security Advisor Remediation
-- Fixes:
--   1. Pin search_path on public.set_updated_at() (lint 0011)
--   2. Move privileged SECURITY DEFINER admin lookup into unexposed schema `internal`
--      using auth.uid() directly (prevents BOLA/user-enumeration and removes
--      public RPC exposure for lints 0028/0029)
--   3. Revoke EXECUTE on SECURITY DEFINER functions from PUBLIC, anon, authenticated

CREATE SCHEMA IF NOT EXISTS internal;
REVOKE ALL ON SCHEMA internal FROM PUBLIC;
REVOKE ALL ON SCHEMA internal FROM anon;
GRANT USAGE ON SCHEMA internal TO authenticated, service_role;

ALTER FUNCTION public.set_updated_at() SET search_path = pg_catalog, public;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO postgres, service_role;

CREATE OR REPLACE FUNCTION internal.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = auth.uid() AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION internal.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.is_admin() TO authenticated, service_role;

ALTER POLICY "profiles_select_own" ON public.profiles
  USING (auth.uid() = id OR internal.is_admin());

ALTER POLICY "user_roles_select_own" ON public.user_roles
  USING (auth.uid() = user_id OR internal.is_admin());

ALTER POLICY "analysis_jobs_select_own" ON public.analysis_jobs
  USING (auth.uid() = user_id OR internal.is_admin());

ALTER POLICY "datasets_select_sample_or_own" ON public.datasets
  USING (
    (is_sample = TRUE AND auth.role() = 'authenticated')
    OR auth.uid() = user_id
    OR internal.is_admin()
  );

ALTER POLICY "data_lab_usage_select_own" ON public.data_lab_usage
  USING (auth.uid() = user_id OR internal.is_admin());

ALTER POLICY "usage_ledger_select_own" ON public.usage_ledger
  USING (auth.uid() = user_id OR internal.is_admin());

ALTER POLICY "scraping_jobs_select_own_or_admin" ON public.scraping_jobs
  USING (auth.uid() = user_id OR internal.is_admin());

ALTER POLICY "scraping_runs_admin_only" ON public.scraping_runs
  USING (internal.is_admin());

ALTER POLICY "webhook_events_admin_only" ON public.webhook_events
  USING (internal.is_admin());

ALTER POLICY "raw_dataset_files_admin_only" ON public.raw_dataset_files
  USING (internal.is_admin());

ALTER POLICY "provider_configs_admin_only" ON public.provider_configs
  USING (internal.is_admin())
  WITH CHECK (internal.is_admin());

ALTER POLICY "system_settings_admin_only" ON public.system_settings
  USING (internal.is_admin())
  WITH CHECK (internal.is_admin());

ALTER POLICY "audit_logs_admin_only" ON public.audit_logs
  USING (internal.is_admin());

ALTER POLICY "browser_sessions_admin_only" ON public.browser_sessions
  USING (internal.is_admin());

ALTER POLICY "browser_runs_admin_only" ON public.browser_runs
  USING (internal.is_admin());

ALTER POLICY "browser_events_admin_only" ON public.browser_events
  USING (internal.is_admin());

ALTER POLICY "scraping_page_checkpoints_admin_only" ON public.scraping_page_checkpoints
  USING (internal.is_admin());

ALTER POLICY "review_extraction_attempts_admin_only" ON public.review_extraction_attempts
  USING (internal.is_admin());

CREATE OR REPLACE FUNCTION public.is_admin(check_user_id UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, internal
AS $$
  SELECT check_user_id IS NOT DISTINCT FROM auth.uid() AND internal.is_admin();
$$;

REVOKE ALL ON FUNCTION public.is_admin(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin(UUID) TO postgres, service_role;

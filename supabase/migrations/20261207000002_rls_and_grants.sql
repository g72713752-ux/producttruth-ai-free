-- ProductTruth AI — Row Level Security Policies and Grants
-- Enforces strict user-scoped isolation, admin role gating, and worker-only privileged tables.

CREATE OR REPLACE FUNCTION public.is_admin(check_user_id UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = check_user_id AND role = 'admin'
  );
$$;

-- Enable RLS on all user-exposed and sensitive tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_category_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraping_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraping_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_dataset_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_quality_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_aspects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_aspect_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_insights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.truth_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_comparisons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_lab_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Profiles: users can read and update only their own profile
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- User roles: users can read own roles; only admins can manage
CREATE POLICY "user_roles_select_own" ON public.user_roles
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- Catalog & intelligence read policies for authenticated users
CREATE POLICY "products_read_authenticated" ON public.products
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "product_listings_read_authenticated" ON public.product_listings
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "product_category_mappings_read_authenticated" ON public.product_category_mappings
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "reviews_read_authenticated" ON public.reviews
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "review_quality_checks_read_authenticated" ON public.review_quality_checks
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "review_analyses_read_authenticated" ON public.review_analyses
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "review_aspects_read_authenticated" ON public.review_aspects
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "review_flags_read_authenticated" ON public.review_flags
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "product_aspect_summaries_read_authenticated" ON public.product_aspect_summaries
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "product_insights_read_authenticated" ON public.product_insights
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "truth_scores_read_authenticated" ON public.truth_scores
  FOR SELECT TO authenticated USING (TRUE);

CREATE POLICY "score_snapshots_read_authenticated" ON public.score_snapshots
  FOR SELECT TO authenticated USING (TRUE);

-- Analysis Jobs: strict user isolation (user sees only their own jobs, admins see metadata)
CREATE POLICY "analysis_jobs_select_own" ON public.analysis_jobs
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "analysis_jobs_insert_own" ON public.analysis_jobs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "analysis_jobs_update_own_cancel" ON public.analysis_jobs
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Saved Products: strict owner isolation
CREATE POLICY "saved_products_all_own" ON public.saved_products
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Product Comparisons: strict owner isolation
CREATE POLICY "product_comparisons_all_own" ON public.product_comparisons
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Assistant Conversations & Messages: strict owner isolation
CREATE POLICY "assistant_conversations_all_own" ON public.assistant_conversations
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "assistant_messages_select_own" ON public.assistant_messages
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.assistant_conversations c
      WHERE c.id = conversation_id AND c.user_id = auth.uid()
    )
  );

CREATE POLICY "assistant_messages_insert_own" ON public.assistant_messages
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.assistant_conversations c
      WHERE c.id = conversation_id AND c.user_id = auth.uid()
    )
  );

-- Data Lab Datasets: sample datasets readable by authenticated users; private datasets owner-only
CREATE POLICY "datasets_select_sample_or_own" ON public.datasets
  FOR SELECT USING (
    (is_sample = TRUE AND auth.role() = 'authenticated')
    OR auth.uid() = user_id
    OR public.is_admin()
  );

CREATE POLICY "datasets_insert_own" ON public.datasets
  FOR INSERT WITH CHECK (auth.uid() = user_id AND is_sample = FALSE);

CREATE POLICY "datasets_delete_own" ON public.datasets
  FOR DELETE USING (auth.uid() = user_id);

-- Data Lab Usage: user reads own usage only
CREATE POLICY "data_lab_usage_select_own" ON public.data_lab_usage
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- Usage Ledger: user reads own ledger entries; admins read all
CREATE POLICY "usage_ledger_select_own" ON public.usage_ledger
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- BYOK API Credentials: owner can read metadata/delete, never readable by other users or admins
CREATE POLICY "api_credentials_select_own" ON public.api_credentials
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "api_credentials_insert_own" ON public.api_credentials
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "api_credentials_delete_own" ON public.api_credentials
  FOR DELETE USING (auth.uid() = user_id);

-- Admin & operational tables: admin-only read, service role writes
CREATE POLICY "scraping_jobs_select_own_or_admin" ON public.scraping_jobs
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "scraping_runs_admin_only" ON public.scraping_runs
  FOR SELECT USING (public.is_admin());

CREATE POLICY "webhook_events_admin_only" ON public.webhook_events
  FOR SELECT USING (public.is_admin());

CREATE POLICY "raw_dataset_files_admin_only" ON public.raw_dataset_files
  FOR SELECT USING (public.is_admin());

CREATE POLICY "provider_configs_admin_only" ON public.provider_configs
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "system_settings_admin_only" ON public.system_settings
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "audit_logs_admin_only" ON public.audit_logs
  FOR SELECT USING (public.is_admin());

-- Explicit grants: revoke broad anon access on private tables
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;

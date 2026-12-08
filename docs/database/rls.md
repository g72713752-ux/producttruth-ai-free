# Row Level Security (RLS)

- `profiles`, `analysis_jobs`, `saved_products`, `product_comparisons`, `assistant_conversations`, `assistant_messages`, `data_lab_usage`, and `api_credentials` enforce `auth.uid() = user_id` isolation.
- `scraping_runs`, `webhook_events`, `raw_dataset_files`, `provider_configs`, `system_settings`, and `audit_logs` are restricted to `public.is_admin()`.
- Broad `anon` table access is revoked (`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon`).

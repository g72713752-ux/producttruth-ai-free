# Database Migrations

1. `20261207000001_initial_schema.sql`: Tables, foreign keys, check constraints, unique indexes (`idx_reviews_source_identity`, `(marketplace, country_code, external_product_id)`, `(user_id, idempotency_key)`), and `on_auth_user_created` trigger.
2. `20261207000002_rls_and_grants.sql`: Enables RLS across all 30 tables and defines user-ownership, authenticated read, and `is_admin()` policies.
3. `20261207000003_storage_buckets.sql`: Creates private buckets (`raw-datasets`, `dataset-exports`, `analysis-artifacts`) with owner-scoped export read RLS.

Apply locally with `pnpm db:reset` (requires Docker + Supabase CLI) and regenerate types via `pnpm db:types`.

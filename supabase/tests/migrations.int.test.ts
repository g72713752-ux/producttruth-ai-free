import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

describe('Supabase PostgreSQL Migrations & RLS Verification', () => {
  const schemaSql = readFileSync(
    resolve(MIGRATIONS_DIR, '20261207000001_initial_schema.sql'),
    'utf8',
  );
  const rlsSql = readFileSync(resolve(MIGRATIONS_DIR, '20261207000002_rls_and_grants.sql'), 'utf8');
  const storageSql = readFileSync(
    resolve(MIGRATIONS_DIR, '20261207000003_storage_buckets.sql'),
    'utf8',
  );

  it('defines all required logical tables from Section 8', () => {
    const requiredTables = [
      'profiles',
      'user_roles',
      'products',
      'product_listings',
      'product_category_mappings',
      'analysis_jobs',
      'scraping_jobs',
      'scraping_runs',
      'webhook_events',
      'raw_dataset_files',
      'reviews',
      'review_quality_checks',
      'review_analyses',
      'review_aspects',
      'review_flags',
      'product_aspect_summaries',
      'product_insights',
      'truth_scores',
      'score_snapshots',
      'saved_products',
      'product_comparisons',
      'assistant_conversations',
      'assistant_messages',
      'datasets',
      'data_lab_usage',
      'usage_ledger',
      'api_credentials',
      'provider_configs',
      'system_settings',
      'audit_logs',
    ];

    for (const table of requiredTables) {
      expect(schemaSql).toContain(`CREATE TABLE public.${table}`);
      expect(rlsSql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
    }
  });

  it('enforces uniqueness constraints on product listings, analysis jobs, and source reviews', () => {
    expect(schemaSql).toContain('UNIQUE (marketplace, country_code, external_product_id)');
    expect(schemaSql).toContain('UNIQUE (user_id, idempotency_key)');
    expect(schemaSql).toContain('CREATE UNIQUE INDEX idx_reviews_source_identity');
  });

  it('configures private storage buckets for raw datasets, exports, and analysis artifacts', () => {
    expect(storageSql).toContain("'raw-datasets'");
    expect(storageSql).toContain("'dataset-exports'");
    expect(storageSql).toContain("'analysis-artifacts'");
    expect(storageSql).toContain('FALSE');
  });

  it('defines forward additive Stagehand browser tables, RLS, and scraping_jobs extensions', () => {
    const stagehandSql = readFileSync(
      resolve(MIGRATIONS_DIR, '20261208000004_stagehand_browser_scraping.sql'),
      'utf8',
    );
    const stagehandTables = [
      'browser_sessions',
      'browser_runs',
      'browser_events',
      'scraping_page_checkpoints',
      'review_extraction_attempts',
    ];

    for (const table of stagehandTables) {
      expect(stagehandSql).toContain(`CREATE TABLE public.${table}`);
      expect(stagehandSql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
    }

    expect(stagehandSql).toContain('ALTER TABLE public.scraping_jobs');
    expect(stagehandSql).toContain('ADD COLUMN IF NOT EXISTS browser_provider');
    expect(stagehandSql).toContain('UNIQUE (scraping_job_id, page_number)');
  });

  it('hardens set_updated_at search_path and SECURITY DEFINER grants in advisor fix migration', () => {
    const securitySql = readFileSync(
      resolve(MIGRATIONS_DIR, '20261209000005_security_advisor_fixes.sql'),
      'utf8',
    );
    expect(securitySql).toContain('ALTER FUNCTION public.set_updated_at() SET search_path');
    expect(securitySql).toContain(
      'REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated',
    );
    expect(securitySql).toContain('CREATE OR REPLACE FUNCTION internal.is_admin()');
    expect(securitySql).toContain('REVOKE ALL ON FUNCTION internal.is_admin() FROM PUBLIC, anon');
    expect(securitySql).toContain(
      'REVOKE ALL ON FUNCTION public.is_admin(UUID) FROM PUBLIC, anon, authenticated',
    );
  });

  it('defines Mem0 pgvector extension, tables, match_vectors RPC, and RLS in additive migration', () => {
    const mem0Sql = readFileSync(
      resolve(MIGRATIONS_DIR, '20261210000006_mem0_scraping_memory.sql'),
      'utf8',
    );
    expect(mem0Sql).toContain('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions');
    for (const tbl of [
      'memories',
      'memory_migrations',
      'mem0_memory_history',
      'scraping_memory_candidates',
      'scraping_memory_events',
    ]) {
      expect(mem0Sql).toContain(`CREATE TABLE IF NOT EXISTS public.${tbl}`);
      expect(mem0Sql).toContain(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    }
    expect(mem0Sql).toContain('CREATE OR REPLACE FUNCTION public.match_vectors(');
    expect(mem0Sql).toContain('SET search_path = public, extensions');
  });
});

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

  it('creates owner-scoped persistent Agent state with row-level security', () => {
    const agentStateSql = readFileSync(
      resolve(MIGRATIONS_DIR, '20261220000008_empiric_agent_state.sql'),
      'utf8',
    );
    expect(agentStateSql).toContain('CREATE TABLE public.empiric_agent_state');
    expect(agentStateSql).toContain(
      'ALTER TABLE public.empiric_agent_state ENABLE ROW LEVEL SECURITY',
    );
    expect(agentStateSql).toContain("current_setting('empiric.owner', true)");
    expect(agentStateSql).toContain(
      'REVOKE ALL ON TABLE public.empiric_agent_state FROM anon, authenticated',
    );
  });
  it('wraps handle_new_user in non-blocking exception handling with logging', () => {
    const migrationSql = readFileSync(
      resolve(MIGRATIONS_DIR, '20261223000011_handle_new_user_exception.sql'),
      'utf8',
    );
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.handle_new_user()');
    expect(migrationSql).toContain('EXCEPTION WHEN OTHERS THEN');
    expect(migrationSql).toContain('RAISE WARNING');
    expect(migrationSql).toContain("'PROFILE_BOOTSTRAP_FAILED'");
    expect(migrationSql).toContain('RETURN NEW;');
  });
});

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import type {
  AnalysisJobRow,
  AuditLogRow,
  BrowserRunRow,
  BrowserSessionRow,
  DataLabUsageRow,
  Database,
  Json,
  ProductListingRow,
  ProfileRow,
  ProviderConfigRow,
  ReviewQualityCheckRow,
  ScrapingJobRow,
  ScrapingPageCheckpointRow,
  ScrapingRunRow,
  SystemSettingRow,
  UsageLedgerRow,
  UserRoleRow,
} from '@producttruth/database-types';
import { assertNoDbError, SupabasePipelineBackend } from '@producttruth/worker/pipeline';
import type {
  IAdminRepository,
  IBudgetQuotaRepository,
  IUsersRepository,
  ProviderConfigEntry,
  QuotaPolicySettings,
} from './domain-repositories.interfaces';

const ACTIVE_QUOTA_STATUSES = [
  'QUEUED',
  'VALIDATING',
  'SCRAPING',
  'INGESTING',
  'NORMALIZING',
  'DEDUPLICATING',
  'ANALYZING',
  'SCORING',
];

export class SupabaseAdminUsersRepository
  implements IAdminRepository, IUsersRepository, IBudgetQuotaRepository
{
  private defaultsSeeded = false;

  constructor(
    private readonly client: SupabaseClient<Database>,
    private readonly config: AppConfig,
    private readonly pipelineBackend: SupabasePipelineBackend,
  ) {}

  private async ensureDefaultSettingsSeeded(): Promise<void> {
    if (this.defaultsSeeded) return;

    const { data: settings, error: setErr } = await this.client
      .from('system_settings')
      .select('key');
    assertNoDbError('system_settings', 'check_defaults', setErr);
    const existingKeys = new Set(((settings ?? []) as Array<{ key: string }>).map((s) => s.key));
    const missingSettings: Array<Partial<SystemSettingRow> & { key: string; value_json: Json }> =
      [];

    if (!existingKeys.has('scraping.kill_switch')) {
      missingSettings.push({
        key: 'scraping.kill_switch',
        value_json: { enabled: false, reason: null },
        description: 'Global live scraping kill switch',
        updated_at: new Date().toISOString(),
      });
    }
    if (!existingKeys.has('scraping.daily_global_budget_usd')) {
      missingSettings.push({
        key: 'scraping.daily_global_budget_usd',
        value_json: { limit: this.config.DAILY_GLOBAL_SCRAPE_BUDGET_USD },
        description: 'Daily global budget cap in USD',
        updated_at: new Date().toISOString(),
      });
    }
    if (!existingKeys.has('quotas.free_tier')) {
      missingSettings.push({
        key: 'quotas.free_tier',
        value_json: {
          reviewsPerProduct: this.config.DEFAULT_FREE_REVIEWS_PER_PRODUCT,
          productsPerDay: this.config.DEFAULT_FREE_PRODUCTS_PER_DAY,
          concurrentJobs: this.config.DEFAULT_FREE_CONCURRENT_JOBS,
          dailyReviews: this.config.DEFAULT_FREE_DAILY_REVIEWS,
        },
        description: 'Free tier daily live scraping quota limits',
        updated_at: new Date().toISOString(),
      });
    }
    if (missingSettings.length > 0) {
      const { error } = await this.client
        .from('system_settings')
        .upsert(missingSettings, { onConflict: 'key' });
      assertNoDbError('system_settings', 'seed_defaults', error);
    }

    const { data: providers, error: provErr } = await this.client
      .from('provider_configs')
      .select('provider_type, provider_name');
    assertNoDbError('provider_configs', 'check_defaults', provErr);
    const existingProviders = new Set(
      ((providers ?? []) as Array<{ provider_type: string; provider_name: string }>).map(
        (p) => `${p.provider_type}:${p.provider_name}`,
      ),
    );
    const seedProviders = [
      {
        provider_type: 'scraping' as const,
        provider_name: 'fixture',
        enabled: true,
        config_json: { mode: 'sample-only' },
        updated_at: new Date().toISOString(),
      },
      {
        provider_type: 'scraping' as const,
        provider_name: 'apify',
        enabled: this.config.SCRAPING_PROVIDER === 'apify',
        config_json: {
          actorServiceUrl: this.config.APIFY_ACTOR_SERVICE_URL,
          flipkartActorId: this.config.APIFY_FLIPKART_ACTOR_ID,
          amazonActorId: this.config.APIFY_AMAZON_ACTOR_ID,
        },
        updated_at: new Date().toISOString(),
      },
      {
        provider_type: 'scraping' as const,
        provider_name: 'hermes-browser',
        enabled: this.config.SCRAPING_PROVIDER === 'browser',
        config_json: {
          browserProvider: this.config.BROWSER_PROVIDER,
          headless: this.config.BROWSER_HEADLESS,
          maxConcurrency: this.config.BROWSER_MAX_CONCURRENCY,
        },
        updated_at: new Date().toISOString(),
      },
      {
        provider_type: 'ai' as const,
        provider_name: 'mock',
        enabled: true,
        config_json: { deterministic: true },
        updated_at: new Date().toISOString(),
      },
      {
        provider_type: 'ai' as const,
        provider_name: this.config.AI_PROVIDER === 'mock' ? 'tokenrouter' : this.config.AI_PROVIDER,
        enabled: this.config.AI_PROVIDER !== 'mock',
        config_json: {
          model: this.config.AI_MODEL,
          baseUrl: this.config.OPENAI_BASE_URL,
        },
        updated_at: new Date().toISOString(),
      },
    ].filter((p) => !existingProviders.has(`${p.provider_type}:${p.provider_name}`));

    if (seedProviders.length > 0) {
      const { error } = await this.client
        .from('provider_configs')
        .upsert(seedProviders, { onConflict: 'provider_type,provider_name' });
      assertNoDbError('provider_configs', 'seed_defaults', error);
    }
    this.defaultsSeeded = true;
  }

  private async writeAuditLog(params: {
    actorUserId: string;
    action: string;
    targetType: string;
    targetId: string | null;
    details: Json;
  }): Promise<void> {
    const { error } = await this.client.from('audit_logs').insert({
      id: randomUUID(),
      actor_user_id: params.actorUserId,
      action: params.action,
      target_type: params.targetType,
      target_id: params.targetId,
      details: params.details,
      ip_address: null,
      created_at: new Date().toISOString(),
    });
    assertNoDbError('audit_logs', 'insert', error);
  }

  async getOverviewMetrics() {
    await this.ensureDefaultSettingsSeeded();
    const today = new Date().toISOString().slice(0, 10);

    const [profRes, jobsRes, revCountRes, qcRes, listRes, ledgerRes, killRes] = await Promise.all([
      this.client.from('profiles').select('id', { count: 'exact', head: true }),
      this.client.from('analysis_jobs').select('id, status'),
      this.client.from('reviews').select('id', { count: 'exact', head: true }),
      this.client.from('review_quality_checks').select('classification'),
      this.client.from('product_listings').select('marketplace'),
      this.client
        .from('usage_ledger')
        .select('actual_cost_usd, estimated_cost_usd')
        .gte('created_at', `${today}T00:00:00.000Z`),
      this.client
        .from('system_settings')
        .select('value_json')
        .eq('key', 'scraping.kill_switch')
        .maybeSingle(),
    ]);

    assertNoDbError('profiles', 'count', profRes.error);
    assertNoDbError('analysis_jobs', 'select_overview', jobsRes.error);
    assertNoDbError('reviews', 'count', revCountRes.error);
    assertNoDbError('review_quality_checks', 'select_overview', qcRes.error);
    assertNoDbError('product_listings', 'select_overview', listRes.error);
    assertNoDbError('usage_ledger', 'select_overview', ledgerRes.error);
    assertNoDbError('system_settings', 'select_kill_switch', killRes.error);

    const jobs = (jobsRes.data ?? []) as Array<{ id: string; status: string }>;
    const qcs = (qcRes.data ?? []) as Array<Pick<ReviewQualityCheckRow, 'classification'>>;
    const listings = (listRes.data ?? []) as Array<Pick<ProductListingRow, 'marketplace'>>;
    const ledger = (ledgerRes.data ?? []) as Array<
      Pick<UsageLedgerRow, 'actual_cost_usd' | 'estimated_cost_usd'>
    >;

    const totalReviews = revCountRes.count ?? 0;
    const qualified = qcs.filter((q) => q.classification === 'QUALIFIED').length;
    const duplicates = qcs.filter((q) => q.classification === 'DUPLICATE').length;
    const suspicious = qcs.filter((q) => q.classification === 'SUSPICIOUS_PATTERN').length;
    const spendTodayUsd = ledger.reduce(
      (sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0),
      0,
    );

    const killSwitch = (killRes.data?.value_json as
      { enabled: boolean; reason: string | null } | undefined) ?? { enabled: false, reason: null };

    return {
      totalUsers: profRes.count ?? 0,
      totalJobs: jobs.length,
      completedJobs: jobs.filter((j) => j.status === 'COMPLETED').length,
      failedJobs: jobs.filter((j) => j.status === 'FAILED').length,
      partialJobs: jobs.filter((j) => j.status === 'PARTIAL').length,
      marketplaceDistribution: {
        amazon: listings.filter((l) => l.marketplace === 'amazon').length,
        flipkart: listings.filter((l) => l.marketplace === 'flipkart').length,
      },
      reviewsCollected: totalReviews,
      reviewsQualified: qualified,
      duplicateRate: totalReviews > 0 ? Math.round((duplicates / totalReviews) * 1000) / 10 : 0,
      suspiciousRate: totalReviews > 0 ? Math.round((suspicious / totalReviews) * 1000) / 10 : 0,
      spendTodayUsd: Math.round(spendTodayUsd * 10000) / 10000,
      killSwitch,
    };
  }

  async listAllJobs(): Promise<AnalysisJobRow[]> {
    const { data, error } = await this.client
      .from('analysis_jobs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    assertNoDbError('analysis_jobs', 'list_admin', error);
    return (data ?? []) as AnalysisJobRow[];
  }

  async retryJob(adminUserId: string, jobId: string): Promise<boolean> {
    const job = await this.pipelineBackend.getAnalysisJob(jobId);
    if (!job || job.status !== 'FAILED') return false;

    await this.pipelineBackend.updateAnalysisJob(jobId, {
      status: 'QUEUED',
      progress: 0,
      error_code: null,
      error_message: null,
      completed_at: null,
    });
    await this.writeAuditLog({
      actorUserId: adminUserId,
      action: 'JOB_RETRY',
      targetType: 'analysis_job',
      targetId: jobId,
      details: {},
    });
    return true;
  }

  async cancelJob(adminUserId: string, jobId: string): Promise<boolean> {
    const job = await this.pipelineBackend.getAnalysisJob(jobId);
    if (
      !job ||
      job.status === 'COMPLETED' ||
      job.status === 'PARTIAL' ||
      job.status === 'FAILED' ||
      job.status === 'CANCELLED'
    )
      return false;

    await this.pipelineBackend.updateAnalysisJob(jobId, {
      status: 'CANCELLED',
      completed_at: new Date().toISOString(),
    });
    await this.writeAuditLog({
      actorUserId: adminUserId,
      action: 'JOB_CANCEL',
      targetType: 'analysis_job',
      targetId: jobId,
      details: {},
    });
    return true;
  }

  async getScrapingMetadata() {
    const [sjRes, srRes, bsRes, brRes, cpRes] = await Promise.all([
      this.client
        .from('scraping_jobs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100),
      this.client
        .from('scraping_runs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100),
      this.client
        .from('browser_sessions')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100),
      this.client
        .from('browser_runs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100),
      this.client
        .from('scraping_page_checkpoints')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    assertNoDbError('scraping_jobs', 'select_admin', sjRes.error);
    assertNoDbError('scraping_runs', 'select_admin', srRes.error);
    assertNoDbError('browser_sessions', 'select_admin', bsRes.error);
    assertNoDbError('browser_runs', 'select_admin', brRes.error);
    assertNoDbError('scraping_page_checkpoints', 'select_admin', cpRes.error);

    const sessions = (bsRes.data ?? []) as BrowserSessionRow[];
    return {
      scrapingJobs: (sjRes.data ?? []) as ScrapingJobRow[],
      scrapingRuns: (srRes.data ?? []) as ScrapingRunRow[],
      // Never expose provider_session_id or internal session tokens to callers
      browserSessions: sessions.map((s) => ({
        id: s.id,
        scrapingJobId: s.scraping_job_id,
        browserProvider: s.browser_provider,
        state: s.state,
        startedAt: s.started_at,
        lastActiveAt: s.last_active_at,
        closedAt: s.closed_at,
        failureReason: s.failure_reason,
      })),
      browserRuns: (brRes.data ?? []) as BrowserRunRow[],
      scrapingPageCheckpoints: (cpRes.data ?? []) as ScrapingPageCheckpointRow[],
    };
  }

  async getProvidersAndSettings() {
    await this.ensureDefaultSettingsSeeded();
    const [provRes, setRes] = await Promise.all([
      this.client.from('provider_configs').select('*'),
      this.client.from('system_settings').select('*'),
    ]);

    assertNoDbError('provider_configs', 'list_admin', provRes.error);
    assertNoDbError('system_settings', 'list_admin', setRes.error);

    const providers: ProviderConfigEntry[] = ((provRes.data ?? []) as ProviderConfigRow[]).map(
      (p) => ({
        providerType: p.provider_type,
        providerName: p.provider_name,
        enabled: p.enabled,
        configJson: (p.config_json ?? {}) as Record<string, unknown>,
      }),
    );

    const systemSettings: Record<string, unknown> = {};
    for (const row of (setRes.data ?? []) as SystemSettingRow[]) {
      systemSettings[row.key] = row.value_json;
    }

    return { providers, systemSettings };
  }

  async getUsageAndDailyQuota() {
    const [ledgerRes, dailyRes] = await Promise.all([
      this.client
        .from('usage_ledger')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200),
      this.client
        .from('data_lab_usage')
        .select('*')
        .order('usage_date', { ascending: false })
        .limit(200),
    ]);
    assertNoDbError('usage_ledger', 'list_admin', ledgerRes.error);
    assertNoDbError('data_lab_usage', 'list_admin', dailyRes.error);
    return {
      usageLedger: (ledgerRes.data ?? []) as UsageLedgerRow[],
      dailyUsage: (dailyRes.data ?? []) as DataLabUsageRow[],
    };
  }

  async listUsers() {
    const [profRes, roleRes] = await Promise.all([
      this.client.from('profiles').select('*').order('created_at', { ascending: false }),
      this.client.from('user_roles').select('*'),
    ]);
    assertNoDbError('profiles', 'list_admin', profRes.error);
    assertNoDbError('user_roles', 'list_admin', roleRes.error);

    const roles = (roleRes.data ?? []) as UserRoleRow[];
    return ((profRes.data ?? []) as ProfileRow[]).map((p) => ({
      id: p.id,
      email: p.email,
      fullName: p.full_name,
      roles: roles.filter((r) => r.user_id === p.id).map((r) => r.role),
      createdAt: p.created_at,
    }));
  }

  async listAuditLogs(): Promise<AuditLogRow[]> {
    const { data, error } = await this.client
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    assertNoDbError('audit_logs', 'list_admin', error);
    return (data ?? []) as AuditLogRow[];
  }

  async updateQuotas(adminUserId: string, quotas: QuotaPolicySettings): Promise<void> {
    const { error } = await this.client.from('system_settings').upsert(
      {
        key: 'quotas.free_tier',
        value_json: quotas as unknown as Json,
        description: 'Free tier daily live scraping quota limits',
        updated_by: adminUserId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' },
    );
    assertNoDbError('system_settings', 'upsert_quotas', error);
    await this.writeAuditLog({
      actorUserId: adminUserId,
      action: 'UPDATE_QUOTAS',
      targetType: 'system_settings',
      targetId: 'quotas.free_tier',
      details: quotas as unknown as Json,
    });
  }

  async updateSettings(
    adminUserId: string,
    patch: {
      dailyGlobalBudgetUsd?: number;
      adminVisibleBrowserWindow?: boolean;
      providerUpdates?: Array<{
        providerType: 'scraping' | 'ai';
        providerName: string;
        enabled: boolean;
      }>;
    },
  ): Promise<void> {
    const now = new Date().toISOString();
    if (patch.dailyGlobalBudgetUsd !== undefined) {
      const { error } = await this.client.from('system_settings').upsert(
        {
          key: 'scraping.daily_global_budget_usd',
          value_json: { limit: patch.dailyGlobalBudgetUsd },
          description: 'Daily global budget cap in USD',
          updated_by: adminUserId,
          updated_at: now,
        },
        { onConflict: 'key' },
      );
      assertNoDbError('system_settings', 'upsert_budget', error);
    }

    if (patch.adminVisibleBrowserWindow !== undefined) {
      const { error } = await this.client.from('system_settings').upsert(
        {
          key: 'browser.admin_visible_window',
          value_json: { enabled: patch.adminVisibleBrowserWindow },
          description: 'Show visible Chromium browser window for admin-initiated live scrapes',
          updated_by: adminUserId,
          updated_at: now,
        },
        { onConflict: 'key' },
      );
      assertNoDbError('system_settings', 'upsert_admin_browser_window', error);
    }

    if (patch.providerUpdates) {
      for (const upd of patch.providerUpdates) {
        const { error } = await this.client
          .from('provider_configs')
          .update({
            enabled: upd.enabled,
            updated_by: adminUserId,
            updated_at: now,
          })
          .eq('provider_type', upd.providerType)
          .eq('provider_name', upd.providerName);
        assertNoDbError('provider_configs', 'update_provider', error);
      }
    }

    await this.writeAuditLog({
      actorUserId: adminUserId,
      action: 'UPDATE_SETTINGS',
      targetType: 'system_settings',
      targetId: 'global',
      details: patch as unknown as Json,
    });
  }

  async setKillSwitch(
    adminUserId: string,
    setting: { enabled: boolean; reason: string | null },
  ): Promise<void> {
    const { error } = await this.client.from('system_settings').upsert(
      {
        key: 'scraping.kill_switch',
        value_json: setting as unknown as Json,
        description: 'Global live scraping kill switch',
        updated_by: adminUserId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' },
    );
    assertNoDbError('system_settings', 'upsert_kill_switch', error);
    await this.writeAuditLog({
      actorUserId: adminUserId,
      action: setting.enabled ? 'ACTIVATE_KILL_SWITCH' : 'RESUME_SCRAPING',
      targetType: 'system_settings',
      targetId: 'scraping.kill_switch',
      details: setting as unknown as Json,
    });
  }

  async updateProfile(
    userId: string,
    patch: { fullName?: string; defaultMarketplace?: 'amazon' | 'flipkart' },
  ): Promise<ProfileRow | null> {
    const { data, error } = await this.client
      .from('profiles')
      .update({
        ...(patch.fullName !== undefined ? { full_name: patch.fullName } : {}),
        ...(patch.defaultMarketplace !== undefined
          ? { default_marketplace: patch.defaultMarketplace }
          : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
      .select('*')
      .maybeSingle();
    assertNoDbError('profiles', 'update_own', error);
    return (data as ProfileRow | null) ?? null;
  }

  async deleteAccount(userId: string): Promise<void> {
    const { error } = await this.client.auth.admin.deleteUser(userId);
    if (error) {
      throw new Error(`Supabase Auth deleteUser failed: ${error.message}`);
    }
  }

  async getQuotaInputs(userId: string, today: string) {
    await this.ensureDefaultSettingsSeeded();
    const [settingsRes, usageRes, activeJobsRes, ledgerRes] = await Promise.all([
      this.client
        .from('system_settings')
        .select('key, value_json')
        .in('key', [
          'quotas.free_tier',
          'scraping.kill_switch',
          'scraping.daily_global_budget_usd',
        ]),
      this.client
        .from('data_lab_usage')
        .select('*')
        .eq('user_id', userId)
        .eq('usage_date', today)
        .maybeSingle(),
      this.client
        .from('analysis_jobs')
        .select('id')
        .eq('user_id', userId)
        .neq('mode', 'sample')
        .in('status', ACTIVE_QUOTA_STATUSES),
      this.client
        .from('usage_ledger')
        .select('actual_cost_usd, estimated_cost_usd')
        .gte('created_at', `${today}T00:00:00.000Z`),
    ]);

    assertNoDbError('system_settings', 'select_quota_settings', settingsRes.error);
    assertNoDbError('data_lab_usage', 'select_quota_usage', usageRes.error);
    assertNoDbError('analysis_jobs', 'select_active_jobs', activeJobsRes.error);
    assertNoDbError('usage_ledger', 'select_today_spend', ledgerRes.error);

    const map = new Map<string, Json>();
    for (const row of (settingsRes.data ?? []) as Array<{ key: string; value_json: Json }>) {
      map.set(row.key, row.value_json);
    }

    const policy = (map.get('quotas.free_tier') as QuotaPolicySettings | undefined) ?? null;
    const killSwitch =
      (map.get('scraping.kill_switch') as
        { enabled: boolean; reason: string | null } | undefined) ?? null;
    const budgetObj = map.get('scraping.daily_global_budget_usd') as { limit?: number } | undefined;
    const globalSpendTodayUsd = (
      (ledgerRes.data ?? []) as Array<
        Pick<UsageLedgerRow, 'actual_cost_usd' | 'estimated_cost_usd'>
      >
    ).reduce((sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0), 0);

    return {
      policy,
      usageRow: (usageRes.data as DataLabUsageRow | null) ?? null,
      activeConcurrentJobs: (activeJobsRes.data ?? []).length,
      killSwitch,
      budgetLimit: typeof budgetObj?.limit === 'number' ? budgetObj.limit : null,
      globalSpendTodayUsd,
    };
  }

  async hasByokCredential(userId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('api_credentials')
      .select('id')
      .eq('user_id', userId)
      .eq('provider', 'apify')
      .maybeSingle();
    assertNoDbError('api_credentials', 'check_byok', error);
    return Boolean(data);
  }

  async recordLiveUsage(params: {
    userId: string;
    analysisJobId: string;
    provider: string;
    reviewsCount: number;
    estimatedCostUsd: number;
    actualCostUsd?: number | null;
  }): Promise<void> {
    await this.pipelineBackend.recordLiveUsage(params);
  }
}

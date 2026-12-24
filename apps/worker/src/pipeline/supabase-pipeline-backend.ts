import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnalysisJobRow,
  Database,
  Json,
  ProductListingRow,
  ProductRow,
  RawDatasetFileRow,
  ReviewRow,
} from '@producttruth/database-types';
import type {
  IPipelineExecutionBackend,
  PersistIntelligenceAndTruthScoreParams,
  PersistScrapingTelemetryParams,
  RecordLiveUsageParams,
} from './pipeline-backend.interface.js';

export function assertNoDbError(
  table: string,
  operation: string,
  error: { message: string; code?: string } | null,
): void {
  if (error) {
    const codePart = error.code ? ` [${error.code}]` : '';
    throw new Error(`Supabase ${operation} on "${table}" failed${codePart}: ${error.message}`);
  }
}

export class SupabasePipelineBackend implements IPipelineExecutionBackend {
  readonly mode = 'supabase' as const;

  constructor(protected readonly client: SupabaseClient<Database>) {}

  getClient(): SupabaseClient<Database> {
    return this.client;
  }

  newId(): string {
    return randomUUID();
  }

  async ping(timeoutMs = 2000): Promise<void> {
    const queryPromise = (async () => {
      const { error } = await this.client.from('system_settings').select('key').limit(1);
      assertNoDbError('system_settings', 'ping', error);
    })();
    await Promise.race([
      queryPromise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Supabase ping timed out after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
  }

  async getAdminBrowserVisibility(
    userId: string,
    analysisJobId?: string,
  ): Promise<{ isAdmin: boolean; showVisibleWindow: boolean }> {
    const { data: roleRows, error: roleErr } = await this.client
      .from('user_roles')
      .select('role')
      .eq('user_id', userId);
    assertNoDbError('user_roles', 'select_admin_vis', roleErr);
    const isAdmin = ((roleRows ?? []) as Array<{ role: string }>).some((r) => r.role === 'admin');
    if (!isAdmin) {
      return { isAdmin: false, showVisibleWindow: false };
    }

    const keys = ['browser.admin_visible_window'];
    if (analysisJobId) {
      keys.push(`browser.job_override:${analysisJobId}`);
    }
    const { data: settingsRows } = await this.client
      .from('system_settings')
      .select('key, value_json')
      .in('key', keys);

    const map = new Map<string, { enabled?: boolean }>();
    for (const row of (settingsRows ?? []) as Array<{ key: string; value_json: unknown }>) {
      if (row.value_json && typeof row.value_json === 'object') {
        map.set(row.key, row.value_json as { enabled?: boolean });
      }
    }
    const override = analysisJobId ? map.get(`browser.job_override:${analysisJobId}`) : undefined;
    if (override && typeof override.enabled === 'boolean') {
      return { isAdmin: true, showVisibleWindow: override.enabled };
    }
    const globalSetting = map.get('browser.admin_visible_window');
    return {
      isAdmin: true,
      showVisibleWindow: globalSetting?.enabled ?? true,
    };
  }

  async findAnalysisJobByIdempotency(
    userId: string,
    idempotencyKey: string,
  ): Promise<AnalysisJobRow | null> {
    const { data, error } = await this.client
      .from('analysis_jobs')
      .select('*')
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    assertNoDbError('analysis_jobs', 'select_by_idempotency', error);
    return (data as AnalysisJobRow | null) ?? null;
  }

  async getAnalysisJob(jobId: string): Promise<AnalysisJobRow | null> {
    const { data, error } = await this.client
      .from('analysis_jobs')
      .select('*')
      .eq('id', jobId)
      .maybeSingle();
    assertNoDbError('analysis_jobs', 'select_by_id', error);
    return (data as AnalysisJobRow | null) ?? null;
  }

  async listAnalysisJobsForUser(userId: string): Promise<AnalysisJobRow[]> {
    const { data, error } = await this.client
      .from('analysis_jobs')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    assertNoDbError('analysis_jobs', 'list_by_user', error);
    return (data ?? []) as AnalysisJobRow[];
  }

  async getProductListing(listingId: string): Promise<ProductListingRow | null> {
    const { data, error } = await this.client
      .from('product_listings')
      .select('*')
      .eq('id', listingId)
      .maybeSingle();
    assertNoDbError('product_listings', 'select_by_id', error);
    return (data as ProductListingRow | null) ?? null;
  }

  async getProduct(productId: string): Promise<ProductRow | null> {
    const { data, error } = await this.client
      .from('products')
      .select('*')
      .eq('id', productId)
      .maybeSingle();
    assertNoDbError('products', 'select_by_id', error);
    return (data as ProductRow | null) ?? null;
  }

  async upsertProductAndListing(params: {
    product: ProductRow;
    listing: ProductListingRow;
  }): Promise<{ product: ProductRow; listing: ProductListingRow; created: boolean }> {
    const { data: existingListing, error: findErr } = await this.client
      .from('product_listings')
      .select('*')
      .eq('marketplace', params.listing.marketplace)
      .eq('country_code', params.listing.country_code)
      .eq('external_product_id', params.listing.external_product_id)
      .maybeSingle();
    assertNoDbError('product_listings', 'select_unique', findErr);

    if (existingListing) {
      const listingRow = existingListing as ProductListingRow;
      const existingProduct = await this.getProduct(listingRow.product_id);
      if (existingProduct) {
        return { product: existingProduct, listing: listingRow, created: false };
      }
    }

    const { error: prodErr } = await this.client.from('products').insert(params.product);
    assertNoDbError('products', 'insert', prodErr);

    const { error: listErr } = await this.client.from('product_listings').insert(params.listing);
    if (listErr?.code === '23505') {
      const { data: raceListing, error: raceErr } = await this.client
        .from('product_listings')
        .select('*')
        .eq('marketplace', params.listing.marketplace)
        .eq('country_code', params.listing.country_code)
        .eq('external_product_id', params.listing.external_product_id)
        .single();
      assertNoDbError('product_listings', 'select_race_winner', raceErr);
      const winnerListing = raceListing as ProductListingRow;
      const winnerProduct = await this.getProduct(winnerListing.product_id);
      if (winnerProduct) {
        return { product: winnerProduct, listing: winnerListing, created: false };
      }
    }
    assertNoDbError('product_listings', 'insert', listErr);

    return { product: params.product, listing: params.listing, created: true };
  }

  async updateProductMetadata(
    productId: string,
    patch: Partial<Pick<ProductRow, 'name' | 'brand' | 'category' | 'updated_at'>>,
  ): Promise<void> {
    const { error } = await this.client.from('products').update(patch).eq('id', productId);
    assertNoDbError('products', 'update_metadata', error);
  }

  async createAnalysisJob(row: AnalysisJobRow): Promise<AnalysisJobRow> {
    const { data, error } = await this.client
      .from('analysis_jobs')
      .insert(row)
      .select('*')
      .single();
    assertNoDbError('analysis_jobs', 'insert', error);
    return data as AnalysisJobRow;
  }

  async updateAnalysisJob(jobId: string, patch: Partial<AnalysisJobRow>): Promise<void> {
    const { error } = await this.client.from('analysis_jobs').update(patch).eq('id', jobId);
    assertNoDbError('analysis_jobs', 'update', error);
  }

  async persistScrapingTelemetry(params: PersistScrapingTelemetryParams): Promise<void> {
    // Preserve stable scraping_jobs.id on retry/recovery so FK children never conflict on idempotency_key
    const { data: existingSj, error: sjSelectErr } = await this.client
      .from('scraping_jobs')
      .select('id')
      .eq('idempotency_key', params.scrapingJob.idempotency_key)
      .maybeSingle();
    assertNoDbError('scraping_jobs', 'select_by_idempotency', sjSelectErr);

    const effectiveJobId = existingSj?.id ?? params.scrapingJob.id;
    const jobRow = { ...params.scrapingJob, id: effectiveJobId };
    const runRow = { ...params.scrapingRun, scraping_job_id: effectiveJobId };

    const { error: sjErr } = await this.client
      .from('scraping_jobs')
      .upsert(jobRow, { onConflict: 'idempotency_key' });
    assertNoDbError('scraping_jobs', 'upsert', sjErr);

    const { error: srErr } = await this.client
      .from('scraping_runs')
      .upsert(runRow, { onConflict: 'provider,actor_run_id' });
    assertNoDbError('scraping_runs', 'upsert', srErr);

    if (params.browserSession) {
      const { error: bsErr } = await this.client
        .from('browser_sessions')
        .upsert(
          { ...params.browserSession, scraping_job_id: effectiveJobId },
          { onConflict: 'id' },
        );
      assertNoDbError('browser_sessions', 'upsert', bsErr);
    }

    if (params.browserRun) {
      const { error: brErr } = await this.client
        .from('browser_runs')
        .upsert({ ...params.browserRun, scraping_job_id: effectiveJobId }, { onConflict: 'id' });
      assertNoDbError('browser_runs', 'upsert', brErr);
    }

    if (params.checkpoints && params.checkpoints.length > 0) {
      const { error: cpErr } = await this.client.from('scraping_page_checkpoints').upsert(
        params.checkpoints.map((cp) => ({ ...cp, scraping_job_id: effectiveJobId })),
        { onConflict: 'scraping_job_id,page_number' },
      );
      assertNoDbError('scraping_page_checkpoints', 'upsert', cpErr);
    }
  }

  async insertRawDatasetFile(row: RawDatasetFileRow, rawJsonPayload?: string): Promise<void> {
    if (rawJsonPayload !== undefined) {
      const { error: storageErr } = await this.client.storage
        .from(row.storage_bucket)
        .upload(row.storage_path, rawJsonPayload, {
          contentType: 'application/json',
          upsert: true,
        });
      if (storageErr) {
        throw new Error(
          `Supabase Storage upload to "${row.storage_bucket}/${row.storage_path}" failed: ${storageErr.message}`,
        );
      }
    }

    const { error } = await this.client.from('raw_dataset_files').insert(row);
    assertNoDbError('raw_dataset_files', 'insert', error);
  }

  async upsertReviewsIdempotently(
    listingId: string,
    rows: ReviewRow[],
  ): Promise<{ idMap: Map<string, string>; insertedCount: number; deduplicatedCount: number }> {
    const idMap = new Map<string, string>();
    if (rows.length === 0) {
      return { idMap, insertedCount: 0, deduplicatedCount: 0 };
    }

    // Atomic DB-side upsert: the RPC serializes per listing, inserts with
    // ON CONFLICT DO NOTHING, and resolves existing rows inside the same statement.
    const { data, error } = await this.client.rpc('upsert_reviews_idempotently', {
      p_product_listing_id: listingId,
      p_rows: rows as unknown as Json,
    });
    assertNoDbError('reviews', 'upsert_reviews_idempotently', error);

    let insertedCount = 0;
    let deduplicatedCount = 0;
    for (const row of data ?? []) {
      idMap.set(row.candidate_id, row.review_id);
      if (row.inserted) insertedCount++;
      else deduplicatedCount++;
    }

    if (idMap.size !== rows.length) {
      throw new Error(
        `Supabase upsert_reviews_idempotently returned ${idMap.size} mappings for ${rows.length} candidates.`,
      );
    }

    return { idMap, insertedCount, deduplicatedCount };
  }

  async persistIntelligenceAndTruthScore(
    params: PersistIntelligenceAndTruthScoreParams,
  ): Promise<void> {
    // Crash/recovery idempotency: remove any partial prior derived rows for this analysis_job_id
    const { error: delRaErr } = await this.client
      .from('review_analyses')
      .delete()
      .eq('analysis_job_id', params.analysisJobId);
    assertNoDbError('review_analyses', 'delete_prior_attempt', delRaErr);

    const { error: delQcErr } = await this.client
      .from('review_quality_checks')
      .delete()
      .eq('analysis_job_id', params.analysisJobId);
    assertNoDbError('review_quality_checks', 'delete_prior_attempt', delQcErr);

    const { error: delPasErr } = await this.client
      .from('product_aspect_summaries')
      .delete()
      .eq('analysis_job_id', params.analysisJobId);
    assertNoDbError('product_aspect_summaries', 'delete_prior_attempt', delPasErr);

    const { error: delPiErr } = await this.client
      .from('product_insights')
      .delete()
      .eq('analysis_job_id', params.analysisJobId);
    assertNoDbError('product_insights', 'delete_prior_attempt', delPiErr);

    const { error: delTsErr } = await this.client
      .from('truth_scores')
      .delete()
      .eq('analysis_job_id', params.analysisJobId);
    assertNoDbError('truth_scores', 'delete_prior_attempt', delTsErr);

    const { error: delUlErr } = await this.client
      .from('usage_ledger')
      .delete()
      .eq('analysis_job_id', params.analysisJobId)
      .eq('resource_type', 'ai_inference');
    assertNoDbError('usage_ledger', 'delete_prior_attempt', delUlErr);

    if (params.qualityChecks.length > 0) {
      const { error } = await this.client
        .from('review_quality_checks')
        .upsert(params.qualityChecks, { onConflict: 'review_id,analysis_job_id' });
      assertNoDbError('review_quality_checks', 'upsert', error);
    }

    if (params.reviewAnalyses.length > 0) {
      const { error } = await this.client
        .from('review_analyses')
        .upsert(params.reviewAnalyses, { onConflict: 'review_id,analysis_job_id' });
      assertNoDbError('review_analyses', 'upsert', error);
    }

    if (params.reviewAspects.length > 0) {
      const { error } = await this.client.from('review_aspects').insert(params.reviewAspects);
      assertNoDbError('review_aspects', 'insert', error);
    }

    if (params.aspectSummaries.length > 0) {
      const { error } = await this.client
        .from('product_aspect_summaries')
        .upsert(params.aspectSummaries, { onConflict: 'product_id,analysis_job_id,aspect_name' });
      assertNoDbError('product_aspect_summaries', 'upsert', error);
    }

    if (params.insights.length > 0) {
      const { error } = await this.client.from('product_insights').insert(params.insights);
      assertNoDbError('product_insights', 'insert', error);
    }

    const { error: tsErr } = await this.client
      .from('truth_scores')
      .upsert(params.truthScore, { onConflict: 'product_id,analysis_job_id' });
    assertNoDbError('truth_scores', 'upsert', tsErr);

    const { error: ssErr } = await this.client.from('score_snapshots').insert(params.scoreSnapshot);
    assertNoDbError('score_snapshots', 'insert', ssErr);

    if (params.usageEntries.length > 0) {
      const { error: ulErr } = await this.client.from('usage_ledger').insert(params.usageEntries);
      assertNoDbError('usage_ledger', 'insert', ulErr);
    }
  }

  async recordLiveUsage(params: RecordLiveUsageParams): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    // Atomic DB-side dedupe (scraping_reviews unique per analysis job) + upsert increment.
    const { error } = await this.client.rpc('record_live_usage', {
      p_user_id: params.userId,
      p_analysis_job_id: params.analysisJobId,
      p_provider: params.provider,
      p_reviews_count: params.reviewsCount,
      p_estimated_cost_usd: params.estimatedCostUsd,
      p_actual_cost_usd: params.actualCostUsd ?? null,
      p_usage_date: today,
    });
    assertNoDbError('usage_ledger', 'record_live_usage', error);
  }

  async deleteIsolatedTestRecords(params: {
    analysisJobIds?: string[];
    productIds?: string[];
  }): Promise<void> {
    if (params.analysisJobIds && params.analysisJobIds.length > 0) {
      const { error } = await this.client
        .from('analysis_jobs')
        .delete()
        .in('id', params.analysisJobIds);
      assertNoDbError('analysis_jobs', 'delete_test_records', error);
    }
    if (params.productIds && params.productIds.length > 0) {
      const { error } = await this.client.from('products').delete().in('id', params.productIds);
      assertNoDbError('products', 'delete_test_records', error);
    }
  }
}

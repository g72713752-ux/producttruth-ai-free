import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnalysisJobRow,
  BrowserRunRow,
  BrowserSessionRow,
  Database,
  ProductAspectSummaryRow,
  ProductInsightRow,
  ProductListingRow,
  ProductRow,
  RawDatasetFileRow,
  ReviewAnalysisRow,
  ReviewAspectRow,
  ReviewQualityCheckRow,
  ReviewRow,
  ScoreSnapshotRow,
  ScrapingJobRow,
  ScrapingPageCheckpointRow,
  ScrapingRunRow,
  TruthScoreRow,
  UsageLedgerRow,
} from '@producttruth/database-types';

function assertNoDbError(
  table: string,
  operation: string,
  error: { message: string; code?: string } | null,
): void {
  if (error) {
    const codePart = error.code ? ` [${error.code}]` : '';
    throw new Error(`Supabase ${operation} on "${table}" failed${codePart}: ${error.message}`);
  }
}

export class SupabasePersistenceRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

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
      // Unique race fallback — read winner cleanly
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

  async persistScrapingTelemetry(params: {
    scrapingJob: ScrapingJobRow;
    scrapingRun: ScrapingRunRow;
    browserSession?: BrowserSessionRow;
    browserRun?: BrowserRunRow;
    checkpoints?: ScrapingPageCheckpointRow[];
  }): Promise<void> {
    const { error: sjErr } = await this.client
      .from('scraping_jobs')
      .upsert(params.scrapingJob, { onConflict: 'idempotency_key' });
    assertNoDbError('scraping_jobs', 'upsert', sjErr);

    const { error: srErr } = await this.client
      .from('scraping_runs')
      .upsert(params.scrapingRun, { onConflict: 'provider,actor_run_id' });
    assertNoDbError('scraping_runs', 'upsert', srErr);

    if (params.browserSession) {
      const { error: bsErr } = await this.client
        .from('browser_sessions')
        .upsert(params.browserSession, { onConflict: 'id' });
      assertNoDbError('browser_sessions', 'upsert', bsErr);
    }

    if (params.browserRun) {
      const { error: brErr } = await this.client
        .from('browser_runs')
        .upsert(params.browserRun, { onConflict: 'id' });
      assertNoDbError('browser_runs', 'upsert', brErr);
    }

    if (params.checkpoints && params.checkpoints.length > 0) {
      const { error: cpErr } = await this.client
        .from('scraping_page_checkpoints')
        .upsert(params.checkpoints, { onConflict: 'scraping_job_id,page_number' });
      assertNoDbError('scraping_page_checkpoints', 'upsert', cpErr);
    }
  }

  async insertRawDatasetFile(row: RawDatasetFileRow): Promise<void> {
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

    const { data: existingRows, error: fetchErr } = await this.client
      .from('reviews')
      .select('id, source_review_id, content_hash')
      .eq('product_listing_id', listingId);
    assertNoDbError('reviews', 'select_existing_for_dedup', fetchErr);

    const bySourceId = new Map<string, string>();
    const byHash = new Map<string, string>();
    for (const row of (existingRows ?? []) as Array<{
      id: string;
      source_review_id: string | null;
      content_hash: string;
    }>) {
      if (row.source_review_id) bySourceId.set(row.source_review_id, row.id);
      byHash.set(row.content_hash, row.id);
    }

    const toInsert: ReviewRow[] = [];
    let deduplicatedCount = 0;

    for (const candidate of rows) {
      const existingId =
        (candidate.source_review_id ? bySourceId.get(candidate.source_review_id) : undefined) ??
        byHash.get(candidate.content_hash);
      if (existingId) {
        idMap.set(candidate.id, existingId);
        deduplicatedCount++;
      } else {
        idMap.set(candidate.id, candidate.id);
        if (candidate.source_review_id) bySourceId.set(candidate.source_review_id, candidate.id);
        byHash.set(candidate.content_hash, candidate.id);
        toInsert.push(candidate);
      }
    }

    if (toInsert.length > 0) {
      const { error: insertErr } = await this.client.from('reviews').insert(toInsert);
      assertNoDbError('reviews', 'insert', insertErr);
    }

    return { idMap, insertedCount: toInsert.length, deduplicatedCount };
  }

  async persistIntelligenceAndTruthScore(params: {
    qualityChecks: ReviewQualityCheckRow[];
    reviewAnalyses: ReviewAnalysisRow[];
    reviewAspects: ReviewAspectRow[];
    aspectSummaries: ProductAspectSummaryRow[];
    insights: ProductInsightRow[];
    truthScore: TruthScoreRow;
    scoreSnapshot: ScoreSnapshotRow;
    usageEntries: UsageLedgerRow[];
  }): Promise<void> {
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

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnalysisJobRow,
  AssistantConversationRow,
  AssistantMessageRow,
  Database,
  DatasetRow,
  Json,
  ProductAspectSummaryRow,
  ReviewRow,
  TruthScoreRow,
  UsageLedgerRow,
} from '@producttruth/database-types';
import { assertNoDbError, SupabasePipelineBackend } from '@producttruth/worker/pipeline';
import type {
  IAssistantRepository,
  IDataLabRepository,
  StoredExportArtifact,
} from './domain-repositories.interfaces';

const BASELINE_SAMPLE_DATASETS: DatasetRow[] = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    user_id: null,
    name: 'Amazon India — Sample Wireless ANC Headphones (22 Reviews)',
    description:
      'Explicitly labeled synthetic sample dataset demonstrating positive, mixed, and negative feedback with aspect mentions.',
    marketplace: 'amazon',
    mode: 'sample',
    is_sample: true,
    review_count: 22,
    storage_bucket: null,
    storage_path: 'fixtures/amazon/sony-wh1000xm5-sample.json',
    status: 'READY',
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    user_id: null,
    name: 'Flipkart India — Sample 5G Smartphone 128GB (21 Reviews)',
    description:
      'Explicitly labeled synthetic sample dataset demonstrating Flipkart electronics reviews across camera, display, battery, and thermals.',
    marketplace: 'flipkart',
    mode: 'sample',
    is_sample: true,
    review_count: 21,
    storage_bucket: null,
    storage_path: 'fixtures/flipkart/nothing-phone-2a-sample.json',
    status: 'READY',
    created_at: '2026-12-01T00:00:00.000Z',
  },
];

export class SupabaseAssistantDataLabRepository
  implements IAssistantRepository, IDataLabRepository
{
  private sampleSeedAttempted = false;

  constructor(
    private readonly client: SupabaseClient<Database>,
    private readonly pipelineBackend: SupabasePipelineBackend,
  ) {}

  private async ensureSampleDatasetsSeeded(): Promise<void> {
    if (this.sampleSeedAttempted) return;
    this.sampleSeedAttempted = true;
    const { data, error } = await this.client
      .from('datasets')
      .select('id')
      .eq('is_sample', true)
      .limit(2);
    assertNoDbError('datasets', 'check_sample_seeds', error);
    if ((data ?? []).length === 0) {
      const { error: upsertErr } = await this.client
        .from('datasets')
        .upsert(BASELINE_SAMPLE_DATASETS, { onConflict: 'id' });
      assertNoDbError('datasets', 'seed_sample_datasets', upsertErr);
    }
  }

  async createConversation(params: {
    userId: string;
    productIds: string[];
    title: string;
  }): Promise<AssistantConversationRow> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('assistant_conversations')
      .insert({
        id: randomUUID(),
        user_id: params.userId,
        product_ids: params.productIds,
        title: params.title,
        created_at: now,
        updated_at: now,
      })
      .select('*')
      .single();
    assertNoDbError('assistant_conversations', 'insert', error);
    return data as AssistantConversationRow;
  }

  async listConversationsForUser(userId: string): Promise<AssistantConversationRow[]> {
    const { data, error } = await this.client
      .from('assistant_conversations')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });
    assertNoDbError('assistant_conversations', 'list_by_user', error);
    return (data ?? []) as AssistantConversationRow[];
  }

  async getConversationById(id: string): Promise<AssistantConversationRow | null> {
    const { data, error } = await this.client
      .from('assistant_conversations')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    assertNoDbError('assistant_conversations', 'select_by_id', error);
    return (data as AssistantConversationRow | null) ?? null;
  }

  async listMessages(conversationId: string): Promise<AssistantMessageRow[]> {
    const { data, error } = await this.client
      .from('assistant_messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });
    assertNoDbError('assistant_messages', 'list_by_conversation', error);
    return (data ?? []) as AssistantMessageRow[];
  }

  async getGroundingContext(productIds: string[], keywords: string[]) {
    if (productIds.length === 0) {
      return { candidateReviews: [], aspectStats: [], truthScores: [] };
    }

    const [listRes, aspRes, scoreRes] = await Promise.all([
      this.client.from('product_listings').select('id').in('product_id', productIds),
      this.client.from('product_aspect_summaries').select('*').in('product_id', productIds),
      this.client.from('truth_scores').select('*').in('product_id', productIds),
    ]);
    assertNoDbError('product_listings', 'select_for_assistant', listRes.error);
    assertNoDbError('product_aspect_summaries', 'select_for_assistant', aspRes.error);
    assertNoDbError('truth_scores', 'select_for_assistant', scoreRes.error);

    const listingIds = ((listRes.data ?? []) as Array<{ id: string }>).map((l) => l.id);
    let reviews: ReviewRow[] = [];
    if (listingIds.length > 0) {
      const { data: revData, error: revErr } = await this.client
        .from('reviews')
        .select('*')
        .in('product_listing_id', listingIds)
        .limit(200);
      assertNoDbError('reviews', 'select_for_assistant', revErr);
      reviews = (revData ?? []) as ReviewRow[];
    }

    const candidateReviews = reviews
      .map((r) => {
        const text = `${r.title ?? ''} ${r.review_text ?? ''}`.trim();
        const lower = text.toLowerCase();
        const overlap = keywords.filter((kw) => lower.includes(kw)).length;
        return {
          reviewId: r.id,
          rating: r.rating,
          reviewDate: r.review_date,
          snippet: text.slice(0, 260),
          overlap,
        };
      })
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 8);

    return {
      candidateReviews,
      aspectStats: (aspRes.data ?? []) as ProductAspectSummaryRow[],
      truthScores: (scoreRes.data ?? []) as TruthScoreRow[],
    };
  }

  async saveExchangeAndUsage(params: {
    conversationId: string;
    userId: string;
    question: string;
    answer: string;
    citations: Json;
    insufficientEvidence: boolean;
    modelMetadata: Json;
    providerId: string;
    totalTokens: number;
    estimatedCostUsd: number;
    model: string;
    promptVersion: string;
    durationMs: number;
  }): Promise<AssistantMessageRow> {
    const userMsgTime = new Date().toISOString();
    const assistantMsgTime = new Date(Date.now() + 1).toISOString();

    const { error: uMsgErr } = await this.client.from('assistant_messages').insert({
      id: randomUUID(),
      conversation_id: params.conversationId,
      role: 'user',
      content: params.question,
      citations: [],
      insufficient_evidence: false,
      model_metadata: null,
      created_at: userMsgTime,
    });
    assertNoDbError('assistant_messages', 'insert_user_msg', uMsgErr);

    const { data: assistantMsg, error: aMsgErr } = await this.client
      .from('assistant_messages')
      .insert({
        id: randomUUID(),
        conversation_id: params.conversationId,
        role: 'assistant',
        content: params.answer,
        citations: params.citations,
        insufficient_evidence: params.insufficientEvidence,
        model_metadata: params.modelMetadata,
        created_at: assistantMsgTime,
      })
      .select('*')
      .single();
    assertNoDbError('assistant_messages', 'insert_assistant_msg', aMsgErr);

    const { error: convErr } = await this.client
      .from('assistant_conversations')
      .update({ updated_at: assistantMsgTime })
      .eq('id', params.conversationId);
    assertNoDbError('assistant_conversations', 'update_timestamp', convErr);

    const { error: ledgerErr } = await this.client.from('usage_ledger').insert({
      id: randomUUID(),
      user_id: params.userId,
      analysis_job_id: null,
      scraping_run_id: null,
      provider: params.providerId,
      resource_type: 'ai_assistant',
      units: params.totalTokens,
      estimated_cost_usd: params.estimatedCostUsd,
      actual_cost_usd: params.estimatedCostUsd,
      currency: 'USD',
      metadata: {
        model: params.model,
        promptVersion: params.promptVersion,
        durationMs: params.durationMs,
      },
      created_at: assistantMsgTime,
    });
    assertNoDbError('usage_ledger', 'insert_assistant_usage', ledgerErr);

    return assistantMsg as AssistantMessageRow;
  }

  async listAccessibleDatasets(userId: string): Promise<DatasetRow[]> {
    await this.ensureSampleDatasetsSeeded();
    const { data, error } = await this.client
      .from('datasets')
      .select('*')
      .or(`is_sample.eq.true,user_id.eq.${userId}`)
      .order('created_at', { ascending: false });
    assertNoDbError('datasets', 'list_accessible', error);
    return (data ?? []) as DatasetRow[];
  }

  async getDatasetById(id: string): Promise<DatasetRow | null> {
    await this.ensureSampleDatasetsSeeded();
    const { data, error } = await this.client
      .from('datasets')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    assertNoDbError('datasets', 'select_by_id', error);
    return (data as DatasetRow | null) ?? null;
  }

  async listReviewsForDataset(dataset: DatasetRow): Promise<Record<string, unknown>[]> {
    if (dataset.storage_bucket && dataset.storage_path) {
      const { data: fileBlob, error } = await this.client.storage
        .from(dataset.storage_bucket)
        .download(dataset.storage_path);
      if (error || !fileBlob) {
        return [];
      }
      const raw = await fileBlob.text();
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed as Record<string, unknown>[];
      if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { reviews?: unknown }).reviews)
      ) {
        return (parsed as { reviews: Record<string, unknown>[] }).reviews;
      }
    }
    return [];
  }

  async createScrapeAnalysisJob(params: {
    userId: string;
    marketplace: 'amazon' | 'flipkart';
    countryCode: string;
    externalProductId: string;
    canonicalUrl: string;
    currency: string | null;
    mode: 'sample' | 'standard';
    reviewLimit: number;
  }): Promise<{ jobId: string; productId: string }> {
    const now = new Date().toISOString();
    const provisionalProductId = randomUUID();
    const provisionalListingId = randomUUID();

    const { product, listing } = await this.pipelineBackend.upsertProductAndListing({
      product: {
        id: provisionalProductId,
        name: `${params.marketplace.toUpperCase()} Data Lab ${params.externalProductId}`,
        brand: null,
        category: 'electronics',
        description: null,
        image_url: null,
        created_at: now,
        updated_at: now,
      },
      listing: {
        id: provisionalListingId,
        product_id: provisionalProductId,
        marketplace: params.marketplace,
        external_product_id: params.externalProductId,
        canonical_url: params.canonicalUrl,
        country_code: params.countryCode,
        currency: params.currency,
        last_scraped_at: null,
        created_at: now,
      },
    });

    const jobId = randomUUID();
    await this.pipelineBackend.createAnalysisJob({
      id: jobId,
      user_id: params.userId,
      product_listing_id: listing.id,
      status: 'QUEUED',
      progress: 0,
      mode: params.mode,
      requested_review_limit: params.reviewLimit,
      collected_review_count: 0,
      qualified_review_count: 0,
      rejected_review_count: 0,
      error_code: null,
      error_message: null,
      idempotency_key: `datalab-${jobId}`,
      pipeline_version: 'v1.0.0',
      started_at: null,
      completed_at: null,
      created_at: now,
    });

    return { jobId, productId: product.id };
  }

  async getAnalysisJobById(jobId: string): Promise<AnalysisJobRow | null> {
    return this.pipelineBackend.getAnalysisJob(jobId);
  }

  async listUserHistory(
    userId: string,
  ): Promise<{ jobs: AnalysisJobRow[]; ledger: UsageLedgerRow[] }> {
    const [jobsRes, ledgerRes] = await Promise.all([
      this.client
        .from('analysis_jobs')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      this.client
        .from('usage_ledger')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
    ]);

    assertNoDbError('analysis_jobs', 'list_user_history', jobsRes.error);
    assertNoDbError('usage_ledger', 'list_user_history', ledgerRes.error);

    return {
      jobs: (jobsRes.data ?? []) as AnalysisJobRow[],
      ledger: (ledgerRes.data ?? []) as UsageLedgerRow[],
    };
  }

  async saveExportArtifact(artifact: StoredExportArtifact): Promise<void> {
    const storagePath = `exports/${artifact.id}.json`;
    const payload = JSON.stringify(artifact);
    const { error } = await this.client.storage
      .from('dataset-exports')
      .upload(storagePath, payload, {
        contentType: 'application/json',
        upsert: true,
      });
    if (error) {
      throw new Error(`Failed to persist Data Lab export in Supabase Storage: ${error.message}`);
    }
  }

  async getExportArtifact(id: string): Promise<StoredExportArtifact | null> {
    const storagePath = `exports/${id}.json`;
    const { data, error } = await this.client.storage.from('dataset-exports').download(storagePath);
    if (error || !data) {
      return null;
    }
    const text = await data.text();
    return JSON.parse(text) as StoredExportArtifact;
  }
}

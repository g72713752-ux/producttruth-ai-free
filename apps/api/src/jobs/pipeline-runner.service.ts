import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import type {
  AnalysisJobRow,
  BrowserRunRow,
  BrowserSessionRow,
  ProductAspectSummaryRow,
  ProductInsightRow,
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
import {
  GeminiAIProvider,
  MockAIProvider,
  OpenAICompatibleAIProvider,
  ProductIntelligencePipeline,
  type AIProvider,
} from '@producttruth/ai-contracts';
import { hasLiveAIConfig, hasLiveStagehandConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { calculateTruthScore, type ScoringReviewInput } from '@producttruth/scoring-engine';
import {
  createReviewNormalizer,
  FixtureScrapingProvider,
  ReviewQualityEngine,
  type ScrapingProvider,
} from '@producttruth/scraping-contracts';
import {
  QUEUE_NAMES,
  type AnalysisMode,
  type JobStatus,
  type Marketplace,
} from '@producttruth/shared-contracts';
import type { StagehandModuleContext } from '@producttruth/worker/stagehand';
import { loadStagehandPackage } from './stagehand-loader';
import { sha256Hex } from '../common/crypto';
import { DataStoreService } from '../common/data-store.service';
import { BudgetQuotaService } from '../scraping/budget-quota.service';
import { assertValidJobTransition, isTerminalStatus } from './job-state-machine';

function resolveFixturesDir(): string {
  const candidates = [resolve(process.cwd(), 'fixtures'), resolve(process.cwd(), '../../fixtures')];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]!;
}

function validateRedisUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('QUEUE_MODE=bullmq requires a non-empty REDIS_URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid REDIS_URL configured for QUEUE_MODE=bullmq: ${trimmed}`);
  }
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(
      `Unsupported REDIS_URL protocol "${parsed.protocol}" for QUEUE_MODE=bullmq; expected redis: or rediss:.`,
    );
  }
  return trimmed;
}

@Injectable()
export class PipelineRunnerService implements OnModuleDestroy {
  private readonly logger = createLogger({ service: 'api-pipeline-runner' });
  private bullQueue: Queue | null = null;
  private stagehandModule: StagehandModuleContext | null = null;
  private stagehandFixtureOrigin: string | undefined;

  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
  ) {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      const redisUrl = validateRedisUrl(this.store.config.REDIS_URL);
      this.bullQueue = new Queue(QUEUE_NAMES.PRODUCT_SCRAPE, {
        connection: { url: redisUrl, maxRetriesPerRequest: null },
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.bullQueue) {
      await this.bullQueue.close();
      this.bullQueue = null;
    }
  }

  async pingRedis(timeoutMs = 2000): Promise<void> {
    const redisUrl = validateRedisUrl(this.store.config.REDIS_URL);
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      connectTimeout: timeoutMs,
    });
    client.on('error', () => {
      // Handled via awaited connect/ping call below
    });

    try {
      await Promise.race([
        (async () => {
          await client.connect();
          const pong = await client.ping();
          if (pong !== 'PONG') {
            throw new Error(`Unexpected Redis PING response: ${pong}`);
          }
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Redis PING timed out after ${timeoutMs}ms`)),
            timeoutMs,
          ),
        ),
      ]);
    } finally {
      client.disconnect(false);
    }
  }

  configureStagehandFixtureOrigin(origin?: string): void {
    this.stagehandFixtureOrigin = origin;
    this.stagehandModule = null;
  }

  async getStagehandModule(): Promise<StagehandModuleContext> {
    if (!this.stagehandModule) {
      const pkg = await loadStagehandPackage();
      this.stagehandModule = pkg.createStagehandModule(this.store.config, {
        allowedFixtureOrigin: this.stagehandFixtureOrigin,
      });
    }
    return this.stagehandModule;
  }

  async getBrowserHealth() {
    if (!hasLiveStagehandConfig(this.store.config)) {
      return {
        healthy: this.store.config.SCRAPING_PROVIDER === 'fixture',
        provider: this.store.config.SCRAPING_PROVIDER,
        browserProvider: this.store.config.STAGEHAND_BROWSER_PROVIDER,
        activeBrowsers: 0,
        maxConcurrency: this.store.config.STAGEHAND_BROWSER_MAX_CONCURRENCY,
        memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        message:
          this.store.config.SCRAPING_PROVIDER === 'fixture'
            ? 'Running in fixture sample mode (Stagehand live browser disabled).'
            : 'Stagehand browser runtime disabled.',
        checkedAt: new Date().toISOString(),
      };
    }
    const mod = await this.getStagehandModule();
    return mod.getHealth();
  }

  async enqueueAnalysisJob(jobId: string): Promise<void> {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      if (!this.bullQueue) {
        throw new Error('BullMQ queue is not initialized; refusing silent in-memory fallback.');
      }
      await this.pingRedis(2500);
      await this.bullQueue.add(
        'execute-analysis',
        { analysisJobId: jobId },
        {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      );
      return;
    }

    // In-memory async execution for explicit QUEUE_MODE=in-memory (dev/CI without Redis)
    setImmediate(() => {
      void this.executeJobPipeline(jobId).catch((err: unknown) => {
        this.logger.error('In-memory pipeline failed', {
          job_id: jobId,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      });
    });
  }

  async executeJobPipeline(jobId: string): Promise<void> {
    const job = await this.getJobOrThrow(jobId);
    if (isTerminalStatus(job.status as JobStatus)) {
      return;
    }

    try {
      await this.transitionJob(jobId, 'VALIDATING', 10);
      const listing = this.store.isSupabaseMode
        ? await this.store.requireSupabaseRepo().getProductListing(job.product_listing_id)
        : this.store.readLocalState().productListings.find((l) => l.id === job.product_listing_id);
      if (!listing) {
        throw new Error(`Product listing not found: ${job.product_listing_id}`);
      }
      const product = this.store.isSupabaseMode
        ? await this.store.requireSupabaseRepo().getProduct(listing.product_id)
        : this.store.readLocalState().products.find((p) => p.id === listing.product_id);
      if (!product) {
        throw new Error(`Product not found: ${listing.product_id}`);
      }

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'SCRAPING', 25);

      const scrapingProvider = await this.resolveScrapingProvider(job.mode as AnalysisMode);
      const run = await scrapingProvider.start({
        marketplace: listing.marketplace,
        countryCode: listing.country_code,
        productExternalId: listing.external_product_id,
        canonicalUrl: listing.canonical_url,
        maxReviews: job.requested_review_limit,
        idempotencyKey: job.idempotency_key,
      });

      const scrapingJobId = this.store.newId();
      const now = new Date().toISOString();
      const stagehandDetails =
        scrapingProvider.name === 'stagehand'
          ? (await this.getStagehandModule()).provider.getRunDetails(run.runId)
          : undefined;

      const scrapingJobRow: ScrapingJobRow = {
        id: scrapingJobId,
        analysis_job_id: jobId,
        product_listing_id: listing.id,
        user_id: job.user_id,
        provider: scrapingProvider.name,
        mode: job.mode,
        status: run.status,
        requested_limit: job.requested_review_limit,
        idempotency_key: `${job.idempotency_key}:scrape`,
        browser_provider:
          scrapingProvider.name === 'stagehand'
            ? this.store.config.STAGEHAND_BROWSER_PROVIDER
            : null,
        current_page_number: stagehandDetails?.checkpoints.length ?? 0,
        failed_review_count: stagehandDetails?.invalidRecords.length ?? 0,
        blocked_reason: stagehandDetails?.blockedReason ?? null,
        stagehand_version: scrapingProvider.name === 'stagehand' ? '4.5.0' : null,
        created_at: now,
        updated_at: now,
      };
      const scrapingRunRow: ScrapingRunRow = {
        id: this.store.newId(),
        scraping_job_id: scrapingJobId,
        provider: scrapingProvider.name,
        actor_id: run.actorId,
        actor_run_id: run.runId,
        dataset_id: run.datasetId,
        actor_status: run.status,
        attempt_number: 1,
        started_at: run.startedAt,
        finished_at: run.status === 'SUCCEEDED' || run.status === 'FAILED' ? now : null,
        estimated_cost: run.estimatedCostUsd,
        actual_cost: run.provider === 'fixture' || run.provider === 'stagehand' ? 0 : null,
        currency: 'USD',
        error_code: stagehandDetails?.status === 'BLOCKED' ? 'ACCESS_BLOCKED' : null,
        error_message: stagehandDetails?.blockedReason ?? null,
        created_at: now,
      };
      const browserSessionRowId = this.store.newId();
      const browserSessionRow: BrowserSessionRow | undefined = stagehandDetails
        ? {
            id: browserSessionRowId,
            scraping_job_id: scrapingJobId,
            browser_provider: this.store.config.STAGEHAND_BROWSER_PROVIDER,
            provider_session_id: null,
            state: stagehandDetails.status === 'BLOCKED' ? 'FAILED' : 'CLOSED',
            started_at: run.startedAt,
            last_active_at: now,
            closed_at: now,
            failure_reason: stagehandDetails.blockedReason ?? null,
            created_at: now,
          }
        : undefined;
      const browserRunRow: BrowserRunRow | undefined = stagehandDetails
        ? {
            id: this.store.newId(),
            scraping_job_id: scrapingJobId,
            browser_session_id: browserSessionRowId,
            marketplace: listing.marketplace,
            adapter_version: 'v1.0.0',
            extraction_version: 'v1.0.0',
            status: stagehandDetails.status,
            pages_processed: stagehandDetails.metrics.pagesProcessed,
            reviews_extracted: stagehandDetails.metrics.reviewsExtracted,
            reviews_validated: stagehandDetails.metrics.reviewsValidated,
            browser_startup_ms: stagehandDetails.metrics.browserStartupMs,
            navigation_ms: stagehandDetails.metrics.navigationMs,
            extract_ms: stagehandDetails.metrics.extractMs,
            observe_ms: stagehandDetails.metrics.observeMs,
            model_tokens_total: stagehandDetails.metrics.modelTokensTotal,
            blocked_reason: stagehandDetails.blockedReason ?? null,
            created_at: now,
          }
        : undefined;
      const checkpointRows: ScrapingPageCheckpointRow[] = (stagehandDetails?.checkpoints ?? []).map(
        (cp) => ({
          id: this.store.newId(),
          scraping_job_id: scrapingJobId,
          marketplace: cp.marketplace,
          page_number: cp.pageNumber,
          page_url: cp.pageUrl,
          next_page_url: cp.nextPageUrl,
          page_fingerprint: cp.pageFingerprint,
          reviews_collected: cp.reviewsCollected,
          page_status: cp.pageStatus,
          last_processed_at: cp.lastProcessedAt,
          created_at: now,
        }),
      );

      if (this.store.isSupabaseMode) {
        await this.store.requireSupabaseRepo().persistScrapingTelemetry({
          scrapingJob: scrapingJobRow,
          scrapingRun: scrapingRunRow,
          browserSession: browserSessionRow,
          browserRun: browserRunRow,
          checkpoints: checkpointRows,
        });
      } else {
        this.store.mutateLocalState((state) => {
          state.scrapingJobs.push(scrapingJobRow);
          state.scrapingRuns.push(scrapingRunRow);
          if (browserSessionRow) state.browserSessions.push(browserSessionRow);
          if (browserRunRow) state.browserRuns.push(browserRunRow);
          for (const cpRow of checkpointRows) state.scrapingPageCheckpoints.push(cpRow);
        });
      }

      // Poll if external Actor is still RUNNING (bounded polling fallback)
      let finalStatus = await scrapingProvider.getRunStatus(run.runId);
      let pollAttempts = 0;
      while (
        (finalStatus.status === 'READY' || finalStatus.status === 'RUNNING') &&
        pollAttempts < 30
      ) {
        if (await this.isJobCancelled(jobId)) {
          await scrapingProvider.cancel(run.runId);
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
        finalStatus = await scrapingProvider.getRunStatus(run.runId);
        pollAttempts++;
      }

      if (finalStatus.status !== 'SUCCEEDED' || !finalStatus.datasetId) {
        throw new Error(
          `Scraping run ended with status ${finalStatus.status}${
            finalStatus.errorMessage ? `: ${finalStatus.errorMessage}` : ''
          }`,
        );
      }

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'INGESTING', 45);

      // Paginated dataset retrieval
      const rawItems: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      do {
        const page = await scrapingProvider.getDatasetItems(finalStatus.datasetId, cursor);
        rawItems.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      const rawJsonPayload = JSON.stringify(rawItems);
      const rawFileId = this.store.newId();
      const rawStoragePath = `${listing.marketplace}/${listing.external_product_id}/${jobId}.json`;
      const isSample = scrapingProvider.name === 'fixture' || job.mode === 'sample';
      const rawFileRow: RawDatasetFileRow = {
        id: rawFileId,
        scraping_run_id: null,
        product_listing_id: listing.id,
        storage_bucket: 'raw-datasets',
        storage_path: rawStoragePath,
        record_count: rawItems.length,
        byte_size: Buffer.byteLength(rawJsonPayload, 'utf8'),
        sha256: sha256Hex(rawJsonPayload),
        provider: scrapingProvider.name,
        actor_id: run.actorId,
        actor_version: 'v1',
        normalization_version: 'v1.0.0',
        is_sample: isSample,
        created_at: new Date().toISOString(),
      };
      const firstWithMeta = rawItems.find((item) => typeof item.productName === 'string');

      if (this.store.isSupabaseMode) {
        const repo = this.store.requireSupabaseRepo();
        await repo.insertRawDatasetFile(rawFileRow);
        if (firstWithMeta) {
          const updatedCategory =
            typeof firstWithMeta.category === 'string' ? firstWithMeta.category : product.category;
          product.category = updatedCategory;
          await repo.updateProductMetadata(product.id, {
            ...(typeof firstWithMeta.productName === 'string'
              ? { name: firstWithMeta.productName }
              : {}),
            ...(typeof firstWithMeta.brand === 'string' ? { brand: firstWithMeta.brand } : {}),
            ...(typeof firstWithMeta.category === 'string'
              ? { category: firstWithMeta.category }
              : {}),
            updated_at: new Date().toISOString(),
          });
        }
      } else {
        this.store.mutateLocalState((state) => {
          state.rawDatasetFiles.push(rawFileRow);
          if (firstWithMeta) {
            const prod = state.products.find((p) => p.id === product.id);
            if (prod) {
              if (typeof firstWithMeta.productName === 'string') {
                prod.name = firstWithMeta.productName;
              }
              if (typeof firstWithMeta.brand === 'string') {
                prod.brand = firstWithMeta.brand;
              }
              if (typeof firstWithMeta.category === 'string') {
                prod.category = firstWithMeta.category;
              }
            }
          }
        });
      }

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'NORMALIZING', 60);

      const normalizer = createReviewNormalizer(listing.marketplace as Marketplace);
      const acceptedNormalized: Array<{
        id: string;
        contentHash: string;
        review: NonNullable<ReturnType<typeof normalizer.normalize>['review']>;
      }> = [];
      let rejectedCount = 0;

      for (const raw of rawItems) {
        const outcome = normalizer.normalize(raw, {
          marketplace: listing.marketplace as Marketplace,
          countryCode: listing.country_code,
          productExternalId: listing.external_product_id,
          rawPayloadReference: `${rawStoragePath}#${rawFileId}`,
        });

        if (!outcome.accepted || !outcome.review || !outcome.contentHash) {
          rejectedCount++;
          continue;
        }

        const reviewId = this.store.newId();
        acceptedNormalized.push({
          id: reviewId,
          contentHash: outcome.contentHash,
          review: outcome.review,
        });
      }

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'DEDUPLICATING', 70);

      const qualityEngine = new ReviewQualityEngine();
      const assessments = qualityEngine.assessBatch(acceptedNormalized);

      const candidateReviewRows: ReviewRow[] = acceptedNormalized.map((item) => ({
        id: item.id,
        product_listing_id: listing.id,
        source_review_id: item.review.reviewId ?? null,
        rating: item.review.rating ?? null,
        rating_scale: item.review.ratingScale ?? 5,
        title: item.review.title ?? null,
        review_text: item.review.text ?? null,
        review_date: item.review.reviewDate ?? null,
        verified_purchase: item.review.verifiedPurchase ?? null,
        helpful_votes: item.review.helpfulVotes ?? null,
        variant: item.review.variant ?? null,
        source_url: item.review.sourceUrl ?? null,
        content_hash: item.contentHash,
        raw_dataset_file_id: rawFileId,
        is_sample: isSample,
        scraped_at: item.review.scrapedAt,
        created_at: new Date().toISOString(),
      }));

      const qualityRowsToPersist: ReviewQualityCheckRow[] = [];

      if (this.store.isSupabaseMode) {
        const deduped = await this.store
          .requireSupabaseRepo()
          .upsertReviewsIdempotently(listing.id, candidateReviewRows);
        for (const item of acceptedNormalized) {
          const persistedId = deduped.idMap.get(item.id) ?? item.id;
          item.id = persistedId;
          const quality = assessments.get(item.id) ?? Array.from(assessments.values())[0];
          if (quality) {
            qualityRowsToPersist.push({
              id: this.store.newId(),
              review_id: persistedId,
              analysis_job_id: jobId,
              classification: quality.classification,
              quality_score: quality.qualityScore,
              reason_codes: quality.reasonCodes,
              signals: quality.signals,
              created_at: new Date().toISOString(),
            });
          }
        }
      } else {
        this.store.mutateLocalState((state) => {
          // Persist accepted reviews idempotently (upsert by source_review_id or content_hash)
          for (let idx = 0; idx < acceptedNormalized.length; idx++) {
            const item = acceptedNormalized[idx]!;
            const row = candidateReviewRows[idx]!;
            const existing = state.reviews.find(
              (r) =>
                r.product_listing_id === listing.id &&
                ((item.review.reviewId && r.source_review_id === item.review.reviewId) ||
                  r.content_hash === item.contentHash),
            );
            const persistedId = existing ? existing.id : item.id;
            if (!existing) {
              state.reviews.push(row);
            } else {
              item.id = persistedId;
            }

            const quality = assessments.get(item.id) ?? Array.from(assessments.values())[0];
            if (quality) {
              state.reviewQualityChecks.push({
                id: this.store.newId(),
                review_id: persistedId,
                analysis_job_id: jobId,
                classification: quality.classification,
                quality_score: quality.qualityScore,
                reason_codes: quality.reasonCodes,
                signals: quality.signals,
                created_at: new Date().toISOString(),
              });
            }
          }
        });
      }

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'ANALYZING', 82);

      const aiProvider = this.resolveAIProvider();
      const intelligence = new ProductIntelligencePipeline(aiProvider);

      const intelligenceInputs = acceptedNormalized.map((item) => {
        const q = assessments.get(item.id) ?? {
          classification: 'QUALIFIED' as const,
          reasonCodes: [],
        };
        return {
          id: item.id,
          title: item.review.title,
          text: item.review.text,
          rating: item.review.rating,
          ratingScale: item.review.ratingScale,
          reviewDate: item.review.reviewDate,
          qualityClassification: q.classification,
          qualityReasonCodes: q.reasonCodes,
        };
      });

      const sentiments = await intelligence.runSentimentAnalysis(intelligenceInputs);
      const latestProduct: ProductRow = this.store.isSupabaseMode
        ? ((await this.store.requireSupabaseRepo().getProduct(product.id)) ?? product)
        : (this.store.readLocalState().products.find((p) => p.id === product.id) ?? product);
      const { reviewAspects, aspectSummaries } = await intelligence.runAspectExtraction(
        intelligenceInputs,
        latestProduct.category,
      );
      const suspicious = intelligence.detectSuspiciousPatterns(intelligenceInputs);

      const referenceDateIso = new Date().toISOString();
      const trends = intelligence.analyzeTrends(
        intelligenceInputs,
        sentiments,
        referenceDateIso,
        90,
      );
      const insights = intelligence.buildEvidenceInsights({
        aspectSummaries,
        reviewAspects,
        suspiciousReport: suspicious,
        trendReport: trends,
      });

      const analysisIdByReview = new Map<string, string>();
      const reviewAnalysisRows: ReviewAnalysisRow[] = sentiments.map((s) => {
        const analysisId = this.store.newId();
        analysisIdByReview.set(s.reviewId, analysisId);
        return {
          id: analysisId,
          review_id: s.reviewId,
          analysis_job_id: jobId,
          sentiment_label: s.sentimentLabel,
          positive_prob: s.positiveProb,
          neutral_prob: s.neutralProb,
          negative_prob: s.negativeProb,
          confidence: s.confidence,
          provider_id: s.providerId,
          model: s.model,
          prompt_version: s.promptVersion,
          analysis_version: 'v1.0.0',
          analyzed_at: s.analyzedAt,
        };
      });
      const reviewAspectRows: ReviewAspectRow[] = [];
      for (const asp of reviewAspects) {
        const analysisId = analysisIdByReview.get(asp.reviewId);
        if (!analysisId) continue;
        reviewAspectRows.push({
          id: this.store.newId(),
          review_id: asp.reviewId,
          review_analysis_id: analysisId,
          normalized_aspect: asp.normalizedAspect,
          original_wording: asp.originalWording,
          sentiment_label: asp.sentimentLabel,
          evidence_snippet: asp.evidenceSnippet,
          confidence: asp.confidence,
          created_at: new Date().toISOString(),
        });
      }
      const aspectSummaryRows: ProductAspectSummaryRow[] = aspectSummaries.map((summary) => ({
        id: this.store.newId(),
        product_id: product.id,
        analysis_job_id: jobId,
        aspect_name: summary.aspectName,
        positive_count: summary.positiveCount,
        negative_count: summary.negativeCount,
        neutral_count: summary.neutralCount,
        mixed_count: summary.mixedCount,
        total_mentions: summary.totalMentions,
        aspect_score: summary.aspectScore,
        confidence: summary.confidence,
        uncertainty_note: summary.uncertaintyNote,
        created_at: new Date().toISOString(),
      }));
      const insightRows: ProductInsightRow[] = insights.map((insight) => ({
        id: this.store.newId(),
        product_id: product.id,
        analysis_job_id: jobId,
        insight_type: insight.insightType,
        title: insight.title,
        summary: insight.summary,
        aspect: insight.aspect ?? null,
        sentiment: insight.sentiment ?? null,
        review_ids: insight.reviewIds,
        evidence_snippets: insight.evidenceSnippets,
        suspicion_level: insight.suspicionLevel ?? null,
        analysis_version: 'v1.0.0',
        created_at: new Date().toISOString(),
      }));

      if (await this.isJobCancelled(jobId)) return;
      await this.transitionJob(jobId, 'SCORING', 92);

      const sentimentMap = new Map(sentiments.map((s) => [s.reviewId, s]));
      const scoringReviews: ScoringReviewInput[] = acceptedNormalized.map((item) => {
        const quality = assessments.get(item.id) ?? {
          classification: 'QUALIFIED' as const,
          qualityScore: 70,
        };
        const sent = sentimentMap.get(item.id);
        return {
          reviewId: item.id,
          rating: item.review.rating ?? null,
          ratingScale: item.review.ratingScale ?? 5,
          reviewDate: item.review.reviewDate ?? null,
          hasText: Boolean(item.review.text || item.review.title),
          hasProvenance: Boolean(item.review.rawPayloadReference),
          qualityClassification: quality.classification,
          qualityScore: quality.qualityScore,
          sentiment: sent
            ? {
                label: sent.sentimentLabel,
                positiveProb: sent.positiveProb,
                neutralProb: sent.neutralProb,
                negativeProb: sent.negativeProb,
                valid: true,
              }
            : undefined,
        };
      });

      const scoreResult = calculateTruthScore({
        reviews: scoringReviews,
        aspects: aspectSummaries,
        referenceDateIso,
        recentWindowDays: 90,
      });

      const datasetVersion = createHash('sha256').update(rawJsonPayload).digest('hex').slice(0, 12);
      const truthScoreId = this.store.newId();
      const truthScoreRow: TruthScoreRow = {
        id: truthScoreId,
        product_id: product.id,
        analysis_job_id: jobId,
        score_version: scoreResult.scoreVersion,
        truth_score: scoreResult.truthScore,
        confidence_score: scoreResult.confidenceScore,
        eligibility: scoreResult.eligibility,
        warning_level: scoreResult.warningLevel,
        customer_experience_score: scoreResult.components.customerExperience,
        aspect_satisfaction_score: scoreResult.components.aspectSatisfaction,
        experience_consistency_score: scoreResult.components.experienceConsistency,
        recent_experience_score: scoreResult.components.recentExperience,
        review_evidence_quality_score: scoreResult.components.reviewEvidenceQuality,
        available_components: scoreResult.availableComponents,
        qualified_review_count: scoreResult.qualifiedReviewCount,
        recent_window_days: scoreResult.recentWindowDays,
        dataset_version: datasetVersion,
        analysis_version: 'v1.0.0',
        calculated_at: scoreResult.calculatedAt,
      };
      const scoreSnapshotRow: ScoreSnapshotRow = {
        id: this.store.newId(),
        product_id: product.id,
        truth_score_id: truthScoreId,
        score_version: scoreResult.scoreVersion,
        truth_score: scoreResult.truthScore,
        confidence_score: scoreResult.confidenceScore,
        components: {
          customerExperience: scoreResult.components.customerExperience,
          aspectSatisfaction: scoreResult.components.aspectSatisfaction,
          experienceConsistency: scoreResult.components.experienceConsistency,
          recentExperience: scoreResult.components.recentExperience,
          reviewEvidenceQuality: scoreResult.components.reviewEvidenceQuality,
        },
        qualified_review_count: scoreResult.qualifiedReviewCount,
        dataset_version: datasetVersion,
        analysis_version: 'v1.0.0',
        recorded_at: scoreResult.calculatedAt,
      };
      const usageLedgerRows: UsageLedgerRow[] = intelligence.executions.map((exec) => ({
        id: this.store.newId(),
        user_id: job.user_id,
        analysis_job_id: jobId,
        scraping_run_id: null,
        provider: exec.providerId,
        resource_type: 'ai_inference',
        units: exec.totalTokens,
        estimated_cost_usd: exec.estimatedCostUsd,
        actual_cost_usd: exec.estimatedCostUsd,
        currency: 'USD',
        metadata: {
          taskType: exec.taskType,
          model: exec.model,
          promptVersion: exec.promptVersion,
          durationMs: exec.durationMs,
        },
        created_at: new Date().toISOString(),
      }));

      if (this.store.isSupabaseMode) {
        const repo = this.store.requireSupabaseRepo();
        await repo.persistIntelligenceAndTruthScore({
          qualityChecks: qualityRowsToPersist,
          reviewAnalyses: reviewAnalysisRows,
          reviewAspects: reviewAspectRows,
          aspectSummaries: aspectSummaryRows,
          insights: insightRows,
          truthScore: truthScoreRow,
          scoreSnapshot: scoreSnapshotRow,
          usageEntries: usageLedgerRows,
        });
        await repo.updateAnalysisJob(jobId, {
          collected_review_count: rawItems.length,
          qualified_review_count: scoreResult.qualifiedReviewCount,
          rejected_review_count: rejectedCount,
        });
      } else {
        this.store.mutateLocalState((state) => {
          state.reviewAnalyses.push(...reviewAnalysisRows);
          state.reviewAspects.push(...reviewAspectRows);
          state.productAspectSummaries.push(...aspectSummaryRows);
          state.productInsights.push(...insightRows);
          state.truthScores.push(truthScoreRow);
          state.scoreSnapshots.push(scoreSnapshotRow);

          const j = state.analysisJobs.find((row) => row.id === jobId);
          if (j) {
            j.collected_review_count = rawItems.length;
            j.qualified_review_count = scoreResult.qualifiedReviewCount;
            j.rejected_review_count = rejectedCount;
          }

          state.usageLedger.push(...usageLedgerRows);
        });
      }

      if (job.mode !== 'sample') {
        this.budgetQuota.recordLiveUsage({
          userId: job.user_id,
          analysisJobId: jobId,
          provider: scrapingProvider.name,
          reviewsCount: rawItems.length,
          estimatedCostUsd: run.estimatedCostUsd ?? 0,
          actualCostUsd: finalStatus.actualCostUsd,
        });
      }

      const finalJobStatus: JobStatus =
        rejectedCount > 0 && rawItems.length === 0 ? 'PARTIAL' : 'COMPLETED';
      await this.transitionJob(jobId, finalJobStatus, 100);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Pipeline execution error';
      this.logger.error('Analysis pipeline failed', {
        job_id: jobId,
        error_code: 'PIPELINE_FAILED',
        errorMessage: msg,
      });

      if (this.store.isSupabaseMode) {
        try {
          const current = await this.store.requireSupabaseRepo().getAnalysisJob(jobId);
          if (current && !isTerminalStatus(current.status as JobStatus)) {
            await this.store.requireSupabaseRepo().updateAnalysisJob(jobId, {
              status: 'FAILED',
              error_code: 'PIPELINE_FAILED',
              error_message: msg,
              completed_at: new Date().toISOString(),
            });
          }
        } catch (updateErr) {
          this.logger.error('Failed to persist FAILED status to Supabase', {
            job_id: jobId,
            errorMessage: updateErr instanceof Error ? updateErr.message : String(updateErr),
          });
        }
        throw error;
      }

      this.store.mutateLocalState((state) => {
        const j = state.analysisJobs.find((row) => row.id === jobId);
        if (j && !isTerminalStatus(j.status as JobStatus)) {
          j.status = 'FAILED';
          j.error_code = 'PIPELINE_FAILED';
          j.error_message = msg;
          j.completed_at = new Date().toISOString();
        }
      });
    }
  }

  private async resolveScrapingProvider(mode: AnalysisMode): Promise<ScrapingProvider> {
    if (mode === 'sample') {
      return new FixtureScrapingProvider(resolveFixturesDir());
    }

    if (mode === 'byok') {
      throw new Error(
        'BYOK mode is retired; live scraping uses server-managed Stagehand browser execution.',
      );
    }

    if (hasLiveStagehandConfig(this.store.config) || this.stagehandFixtureOrigin) {
      return (await this.getStagehandModule()).provider;
    }

    // Explicit fixture mode when SCRAPING_PROVIDER=fixture and Stagehand is disabled
    return new FixtureScrapingProvider(resolveFixturesDir());
  }

  resolveAIProvider(): AIProvider {
    if (hasLiveAIConfig(this.store.config)) {
      if (
        this.store.config.AI_PROVIDER === 'openai' ||
        this.store.config.AI_PROVIDER === 'tokenrouter'
      ) {
        return new OpenAICompatibleAIProvider({
          providerId: this.store.config.AI_PROVIDER,
          apiKey: this.store.config.OPENAI_API_KEY,
          baseUrl: this.store.config.OPENAI_BASE_URL,
          model: this.store.config.AI_MODEL,
          timeoutMs: this.store.config.AI_REQUEST_TIMEOUT_MS,
        });
      }
      if (this.store.config.AI_PROVIDER === 'gemini') {
        return new GeminiAIProvider({
          apiKey: this.store.config.GEMINI_API_KEY,
          model: this.store.config.AI_MODEL,
          timeoutMs: this.store.config.AI_REQUEST_TIMEOUT_MS,
        });
      }
    }
    return new MockAIProvider();
  }

  private async getJobOrThrow(jobId: string): Promise<AnalysisJobRow> {
    if (this.store.isSupabaseMode) {
      const job = await this.store.requireSupabaseRepo().getAnalysisJob(jobId);
      if (!job) {
        throw new Error(`Analysis job not found: ${jobId}`);
      }
      return job;
    }
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new Error(`Analysis job not found: ${jobId}`);
    }
    return job;
  }

  private async isJobCancelled(jobId: string): Promise<boolean> {
    if (this.store.isSupabaseMode) {
      const job = await this.store.requireSupabaseRepo().getAnalysisJob(jobId);
      return !job || job.status === 'CANCELLED';
    }
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    return !job || job.status === 'CANCELLED';
  }

  private async transitionJob(
    jobId: string,
    nextStatus: JobStatus,
    progress: number,
  ): Promise<void> {
    if (this.store.isSupabaseMode) {
      const repo = this.store.requireSupabaseRepo();
      const j = await repo.getAnalysisJob(jobId);
      if (!j) return;
      assertValidJobTransition(j.status as JobStatus, nextStatus);
      await repo.updateAnalysisJob(jobId, {
        status: nextStatus,
        progress,
        ...(!j.started_at && nextStatus !== 'QUEUED'
          ? { started_at: new Date().toISOString() }
          : {}),
        ...(isTerminalStatus(nextStatus) ? { completed_at: new Date().toISOString() } : {}),
      });
      return;
    }

    this.store.mutateLocalState((state) => {
      const j = state.analysisJobs.find((row) => row.id === jobId);
      if (!j) return;
      assertValidJobTransition(j.status as JobStatus, nextStatus);
      j.status = nextStatus;
      j.progress = progress;
      if (!j.started_at && nextStatus !== 'QUEUED') {
        j.started_at = new Date().toISOString();
      }
      if (isTerminalStatus(nextStatus)) {
        j.completed_at = new Date().toISOString();
      }
    });
  }
}

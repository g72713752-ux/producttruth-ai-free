import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  MockAIProvider,
  ProductIntelligencePipeline,
  type AIProvider,
} from '@producttruth/ai-contracts';
import {
  hasLiveApifyConfig,
  hasLiveBrowserConfig,
  hasLiveStagehandConfig,
} from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { calculateTruthScore, type ScoringReviewInput } from '@producttruth/scoring-engine';
import {
  createReviewNormalizer,
  FixtureScrapingProvider,
  ReviewQualityEngine,
  type ApifyActorsScrapingProvider,
  type QualityAssessment,
  type ScrapingProvider,
} from '@producttruth/scraping-contracts';
import {
  QUEUE_NAMES,
  type AnalysisMode,
  type JobStatus,
  type Marketplace,
} from '@producttruth/shared-contracts';
import {
  createApifyScrapingProvider,
  extractProductMetadataFromRawItems,
  resolveFinalJobStatus,
  resolvePipelineAIProvider,
  resolveScrapingPollPolicy,
  summarizeScrapingIssue,
  syncReviewsToHuggingFace,
  waitForScrapingRunStatus,
} from '@producttruth/worker/pipeline';
import { pingWorkerRedis, validateRedisUrl } from '@producttruth/worker/runtime';
import type { WorkerBrowserModuleContext } from '@producttruth/worker/browser';
import type { StagehandModuleContext } from '@producttruth/worker/stagehand';
import { loadWorkerBrowserPackage } from './browser-loader';
import { loadStagehandPackage } from './stagehand-loader';
import { sha256Hex } from '../common/crypto';
import { isRecoverableAIFailure } from '../common/ai-error-message';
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

@Injectable()
export class PipelineRunnerService implements OnModuleDestroy {
  private readonly logger = createLogger({ service: 'api-pipeline-runner' });
  private bullQueue: Queue | null = null;
  private stagehandModule: StagehandModuleContext | null = null;
  private browserModule: WorkerBrowserModuleContext | null = null;
  private apifyProvider: ApifyActorsScrapingProvider | null = null;
  private stagehandFixtureOrigin: string | undefined;

  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
  ) {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      validateRedisUrl(this.store.config.REDIS_URL);
      this.bullQueue = new Queue(QUEUE_NAMES.PRODUCT_SCRAPE, {
        connection: {
          url: this.store.config.REDIS_URL,
          maxRetriesPerRequest: 1,
          retryStrategy: () => null,
        },
      });
      this.bullQueue.on('error', (error: Error) => {
        this.logger.warn('BullMQ queue connection error', { errorMessage: error.message });
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.bullQueue?.close();
    if (this.browserModule) {
      await this.browserModule.sessionManager
        .closeAllSessions('API shutdown')
        .catch(() => undefined);
      this.browserModule = null;
    }
  }

  configureStagehandFixtureOrigin(origin?: string): void {
    this.stagehandFixtureOrigin = origin;
    this.stagehandModule = null;
    this.browserModule = null;
  }

  getApifyProvider(): ApifyActorsScrapingProvider {
    if (!this.apifyProvider) {
      this.apifyProvider = createApifyScrapingProvider(this.store.config);
    }
    return this.apifyProvider;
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

  async getBrowserModule(): Promise<WorkerBrowserModuleContext> {
    if (!this.browserModule) {
      const pkg = await loadWorkerBrowserPackage();
      this.browserModule = pkg.createWorkerBrowserModule(this.store.config, {
        allowedFixtureOrigin: this.stagehandFixtureOrigin,
      });
    }
    return this.browserModule;
  }

  async getBrowserHealth() {
    if (hasLiveApifyConfig(this.store.config)) {
      const provider = this.getApifyProvider();
      const health = await provider.healthCheck();
      return {
        healthy: health.healthy,
        provider: 'apify',
        browserProvider: null,
        activeBrowsers: 0,
        maxConcurrency: 1,
        memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        message: health.message,
        checkedAt: health.checkedAt,
        apifyConfigured: true,
        apifyActorServiceUrl: this.store.config.APIFY_ACTOR_SERVICE_URL,
      };
    }
    if (this.store.config.SCRAPING_PROVIDER === 'apify') {
      return {
        healthy: false,
        provider: 'apify',
        browserProvider: null,
        activeBrowsers: 0,
        maxConcurrency: 1,
        memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        message:
          'Apify actor service is not configured. Set APIFY_ACTOR_SERVICE_URL and valid actor IDs.',
        checkedAt: new Date().toISOString(),
        apifyConfigured: false,
      };
    }
    if (hasLiveStagehandConfig(this.store.config)) {
      const mod = await this.getStagehandModule();
      return mod.getHealth();
    }
    if (hasLiveBrowserConfig(this.store.config)) {
      const mod = await this.getBrowserModule();
      return mod.getHealth();
    }
    return {
      healthy: this.store.config.SCRAPING_PROVIDER === 'fixture',
      provider: this.store.config.SCRAPING_PROVIDER,
      browserProvider:
        this.store.config.SCRAPING_PROVIDER === 'browser'
          ? this.store.config.BROWSER_PROVIDER
          : this.store.config.STAGEHAND_BROWSER_PROVIDER,
      activeBrowsers: 0,
      maxConcurrency:
        this.store.config.SCRAPING_PROVIDER === 'browser'
          ? this.store.config.BROWSER_MAX_CONCURRENCY
          : this.store.config.STAGEHAND_BROWSER_MAX_CONCURRENCY,
      memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
      message:
        this.store.config.SCRAPING_PROVIDER === 'fixture'
          ? 'Running in fixture sample mode (live browser disabled).'
          : 'Live browser runtime disabled.',
      checkedAt: new Date().toISOString(),
      apifyConfigured: false,
    };
  }

  async enqueueAnalysisJob(jobId: string): Promise<void> {
    if (this.bullQueue) {
      await pingWorkerRedis(this.store.config.REDIS_URL, 1000);
      // BullMQ deduplicates by jobId. A failed/completed job with the same id would otherwise
      // absorb a manual retry and never execute, so remove terminal entries before re-adding.
      const existing = await this.bullQueue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (state === 'failed' || state === 'completed') {
          await existing.remove();
        }
      }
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

    // In-memory async execution for local dev/CI without Redis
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
    const job = this.getJobOrThrow(jobId);
    if (isTerminalStatus(job.status as JobStatus)) {
      return;
    }
    const newlyCreatedReviewIds = new Set<string>();

    try {
      this.transitionJob(jobId, 'VALIDATING', 10);
      const listing = this.store
        .readLocalState()
        .productListings.find((l) => l.id === job.product_listing_id);
      if (!listing) {
        throw new Error(`Product listing not found: ${job.product_listing_id}`);
      }
      const product = this.store.readLocalState().products.find((p) => p.id === listing.product_id);
      if (!product) {
        throw new Error(`Product not found: ${listing.product_id}`);
      }

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'SCRAPING', 25);

      const scrapingProvider = await this.resolveScrapingProvider(job.mode as AnalysisMode);
      const effectiveMaxReviews =
        scrapingProvider.name === 'hermes-browser'
          ? Math.max(
              1,
              Math.min(
                job.requested_review_limit,
                this.store.config.BROWSER_MAX_REVIEWS_PER_PRODUCT,
              ),
            )
          : scrapingProvider.name === 'apify'
            ? Math.max(
                1,
                Math.min(
                  job.requested_review_limit,
                  this.store.config.APIFY_MAX_REVIEWS_PER_PRODUCT,
                ),
              )
            : job.requested_review_limit;
      const run = await scrapingProvider.start({
        marketplace: listing.marketplace,
        countryCode: listing.country_code,
        productExternalId: listing.external_product_id,
        canonicalUrl: listing.canonical_url,
        maxReviews: effectiveMaxReviews,
        idempotencyKey: job.idempotency_key,
        ...(scrapingProvider.name === 'hermes-browser'
          ? {
              headlessOverride: this.store.config.BROWSER_HEADLESS,
              captureScreenshots: false,
              metadata: { analysisJobId: jobId },
            }
          : {}),
      });

      const scrapingJobId = this.store.newId();
      const scrapingRunId = this.store.newId();
      const now = new Date().toISOString();
      const stagehandDetails =
        scrapingProvider.name === 'stagehand'
          ? (await this.getStagehandModule()).provider.getRunDetails(run.runId)
          : undefined;
      const browserDetails =
        scrapingProvider.name === 'hermes-browser'
          ? (await this.getBrowserModule()).provider.getRunDetails(run.runId)
          : undefined;
      const scrapingDetails = stagehandDetails ?? browserDetails;
      const browserProviderName =
        scrapingProvider.name === 'stagehand'
          ? this.store.config.STAGEHAND_BROWSER_PROVIDER
          : scrapingProvider.name === 'hermes-browser'
            ? this.store.config.BROWSER_PROVIDER
            : null;

      this.store.mutateLocalState((state) => {
        state.scrapingJobs.push({
          id: scrapingJobId,
          analysis_job_id: jobId,
          product_listing_id: listing.id,
          user_id: job.user_id,
          provider: scrapingProvider.name,
          mode: job.mode,
          status: run.status,
          requested_limit: job.requested_review_limit,
          idempotency_key: `${job.idempotency_key}:scrape`,
          browser_provider: browserProviderName,
          current_page_number: scrapingDetails?.checkpoints.length ?? 0,
          failed_review_count: scrapingDetails?.invalidRecords.length ?? 0,
          blocked_reason: scrapingDetails?.blockedReason ?? null,
          stagehand_version:
            scrapingProvider.name === 'stagehand'
              ? '4.5.0'
              : scrapingProvider.name === 'hermes-browser'
                ? 'hermes-cdp-1.0.0'
                : null,
          created_at: now,
          updated_at: now,
        });
        state.scrapingRuns.push({
          id: scrapingRunId,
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
          actual_cost:
            run.provider === 'fixture' ||
            run.provider === 'apify' ||
            run.provider === 'stagehand' ||
            run.provider === 'hermes-browser'
              ? 0
              : null,
          currency: 'USD',
          error_code: scrapingDetails?.status === 'BLOCKED' ? 'ACCESS_BLOCKED' : null,
          error_message: scrapingDetails?.blockedReason ?? null,
          created_at: now,
        });

        if (scrapingDetails) {
          const browserSessionRowId = this.store.newId();
          state.browserSessions.push({
            id: browserSessionRowId,
            scraping_job_id: scrapingJobId,
            browser_provider: browserProviderName ?? this.store.config.BROWSER_PROVIDER,
            provider_session_id: null,
            state: scrapingDetails.status === 'BLOCKED' ? 'FAILED' : 'CLOSED',
            started_at: run.startedAt,
            last_active_at: now,
            closed_at: now,
            failure_reason: scrapingDetails.blockedReason ?? null,
            created_at: now,
          });
          state.browserRuns.push({
            id: this.store.newId(),
            scraping_job_id: scrapingJobId,
            browser_session_id: browserSessionRowId,
            marketplace: listing.marketplace,
            adapter_version: 'v1.0.0',
            extraction_version: 'v1.0.0',
            status: scrapingDetails.status,
            pages_processed: scrapingDetails.metrics.pagesProcessed,
            reviews_extracted: scrapingDetails.metrics.reviewsExtracted,
            reviews_validated: scrapingDetails.metrics.reviewsValidated,
            browser_startup_ms: scrapingDetails.metrics.browserStartupMs,
            navigation_ms: scrapingDetails.metrics.navigationMs,
            extract_ms: scrapingDetails.metrics.extractMs,
            observe_ms: scrapingDetails.metrics.observeMs,
            model_tokens_total: scrapingDetails.metrics.modelTokensTotal,
            blocked_reason: scrapingDetails.blockedReason ?? null,
            created_at: now,
          });
          for (const cp of scrapingDetails.checkpoints) {
            state.scrapingPageCheckpoints.push({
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
            });
          }
        }
      });

      // Provider-aware polling (Apify actor service, browser, stagehand, or custom)
      const pollResult = await waitForScrapingRunStatus({
        provider: scrapingProvider,
        runId: run.runId,
        config: this.store.config,
        isCancelled: () => this.isJobCancelled(jobId),
      });
      if (pollResult.cancelled) {
        return;
      }
      const finalStatus = pollResult.status;
      if (pollResult.timedOut) {
        const timeoutMs = resolveScrapingPollPolicy(
          scrapingProvider.name,
          this.store.config,
        ).timeoutMs;
        await scrapingProvider.cancel(run.runId).catch(() => undefined);
        throw new Error(
          `Scraping run timed out after ${timeoutMs}ms with status ${finalStatus.status}`,
        );
      }

      if (finalStatus.status !== 'SUCCEEDED' || !finalStatus.datasetId) {
        throw new Error(
          `Scraping run ended with status ${finalStatus.status}${
            finalStatus.errorMessage ? `: ${finalStatus.errorMessage}` : ''
          }`,
        );
      }

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'INGESTING', 45);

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

      const rawProductMeta = extractProductMetadataFromRawItems(rawItems);
      this.store.mutateLocalState((state) => {
        state.rawDatasetFiles.push({
          id: rawFileId,
          scraping_run_id: scrapingRunId,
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
        });

        // Update product metadata if supplied by dataset items
        if (rawProductMeta.productName || rawProductMeta.brand || rawProductMeta.category) {
          const prod = state.products.find((p) => p.id === product.id);
          if (prod) {
            if (rawProductMeta.productName) {
              prod.name = rawProductMeta.productName;
            }
            if (rawProductMeta.brand) {
              prod.brand = rawProductMeta.brand;
            }
            if (rawProductMeta.category) {
              prod.category = rawProductMeta.category;
            }
            prod.updated_at = new Date().toISOString();
          }
        }
      });

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'NORMALIZING', 60);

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

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'DEDUPLICATING', 70);

      const qualityEngine = new ReviewQualityEngine();
      const assessments = qualityEngine.assessBatch(acceptedNormalized);
      const qualityByPersistedId = new Map<string, QualityAssessment>();
      const seenQualityReviewIds = new Set<string>();

      this.store.mutateLocalState((state) => {
        // Retry idempotency: replace any prior quality checks for this job, then
        // persist the current batch. These rows must remain after scoring so
        // evidence retrieval and the report use the same qualified cohort.
        state.reviewQualityChecks = state.reviewQualityChecks.filter(
          (q) => q.analysis_job_id !== jobId,
        );
        // Persist accepted reviews idempotently (upsert by source_review_id or content_hash)
        for (const item of acceptedNormalized) {
          const originalId = item.id;
          const existing = state.reviews.find(
            (r) =>
              r.product_listing_id === listing.id &&
              ((item.review.reviewId && r.source_review_id === item.review.reviewId) ||
                r.content_hash === item.contentHash),
          );
          const persistedId = existing ? existing.id : item.id;
          if (!existing) {
            newlyCreatedReviewIds.add(persistedId);
            state.reviews.push({
              id: persistedId,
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
            });
          } else {
            item.id = persistedId;
          }

          const quality = assessments.get(originalId) ?? assessments.get(persistedId);
          if (quality && !seenQualityReviewIds.has(persistedId)) {
            seenQualityReviewIds.add(persistedId);
            qualityByPersistedId.set(persistedId, quality);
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

      if (!isSample && acceptedNormalized.length > 0) {
        try {
          const latestProductName =
            this.store.readLocalState().products.find((item) => item.id === product.id)?.name ??
            product.name;
          const archive = await syncReviewsToHuggingFace(this.store.config, {
            platform: listing.marketplace,
            productId: listing.external_product_id,
            productTitle: latestProductName,
            shardKey: listing.external_product_id,
            reviews: acceptedNormalized.map(({ id, review }) => ({
              reviewId: review.reviewId ?? id,
              rating: review.rating ?? null,
              reviewTitle: review.title ?? null,
              reviewText: review.text ?? null,
              reviewerName: review.reviewerName ?? null,
              verifiedPurchase: review.verifiedPurchase ?? null,
              reviewDate: review.reviewDate ?? null,
              scrapedAt: review.scrapedAt,
            })),
          });
          if (archive.shards.length > 0) {
            this.logger.info('Archived reviews to Hugging Face dataset', {
              job_id: jobId,
              shards: archive.shards.map((shard) => ({
                platform: shard.platform,
                remote_path: shard.remote_path,
                row_count: shard.row_count,
                byte_size: shard.byte_size,
              })),
            });
          }
        } catch (error) {
          this.logger.error('Hugging Face review archive failed', {
            job_id: jobId,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'ANALYZING', 82);

      const aiProvider = this.resolveAIProvider(job.mode === 'sample');
      const intelligenceInputs = acceptedNormalized.map((item) => {
        const q = qualityByPersistedId.get(item.id) ?? {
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
      const latestProduct =
        this.store.readLocalState().products.find((p) => p.id === product.id) ?? product;
      const runIntelligence = async (provider: AIProvider) => {
        const pipeline = new ProductIntelligencePipeline(provider, (progress) => {
          this.logger.info('Analysis intelligence progress', {
            job_id: jobId,
            ...progress,
          });
        });
        const sentimentResults = await pipeline.runSentimentAnalysis(intelligenceInputs);
        const aspectResults = await pipeline.runAspectExtraction(
          intelligenceInputs,
          latestProduct.category,
        );
        return {
          pipeline,
          sentiments: sentimentResults,
          reviewAspects: aspectResults.reviewAspects,
          aspectSummaries: aspectResults.aspectSummaries,
        };
      };
      let intelligenceRun: Awaited<ReturnType<typeof runIntelligence>>;
      try {
        intelligenceRun = await runIntelligence(aiProvider);
      } catch (error) {
        if (job.mode === 'sample' || !isRecoverableAIFailure(error)) throw error;
        this.logger.warn(
          'Live AI analysis unavailable; completing analysis with deterministic local fallback',
          {
            job_id: jobId,
            errorMessage: error instanceof Error ? error.message.slice(0, 200) : String(error),
          },
        );
        intelligenceRun = await runIntelligence(new MockAIProvider());
      }
      const intelligence = intelligenceRun.pipeline;
      const sentiments = intelligenceRun.sentiments;
      const { reviewAspects, aspectSummaries } = intelligenceRun;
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

      this.store.mutateLocalState((state) => {
        // Retry idempotency: clear any partial prior derived rows for this analysis job.
        const oldAnalysisIds = new Set(
          state.reviewAnalyses.filter((a) => a.analysis_job_id === jobId).map((a) => a.id),
        );
        const oldTruthScoreIds = new Set(
          state.truthScores.filter((t) => t.analysis_job_id === jobId).map((t) => t.id),
        );
        state.reviewAspects = state.reviewAspects.filter(
          (ra) => !oldAnalysisIds.has(ra.review_analysis_id),
        );
        state.reviewAnalyses = state.reviewAnalyses.filter((a) => a.analysis_job_id !== jobId);
        state.productAspectSummaries = state.productAspectSummaries.filter(
          (p) => p.analysis_job_id !== jobId,
        );
        state.productInsights = state.productInsights.filter((i) => i.analysis_job_id !== jobId);
        state.truthScores = state.truthScores.filter((t) => t.analysis_job_id !== jobId);
        state.scoreSnapshots = state.scoreSnapshots.filter(
          (s) => !oldTruthScoreIds.has(s.truth_score_id),
        );
        state.usageLedger = state.usageLedger.filter(
          (u) => !(u.analysis_job_id === jobId && u.resource_type === 'ai_inference'),
        );

        const analysisIdByReview = new Map<string, string>();
        for (const s of sentiments) {
          const analysisId = this.store.newId();
          analysisIdByReview.set(s.reviewId, analysisId);
          state.reviewAnalyses.push({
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
          });
        }

        for (const asp of reviewAspects) {
          const analysisId = analysisIdByReview.get(asp.reviewId);
          if (!analysisId) continue;
          state.reviewAspects.push({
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

        for (const summary of aspectSummaries) {
          state.productAspectSummaries.push({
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
          });
        }

        for (const insight of insights) {
          state.productInsights.push({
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
          });
        }
      });

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'SCORING', 92);

      const sentimentMap = new Map(sentiments.map((s) => [s.reviewId, s]));
      const aspectMentionCountByReview = new Map<string, number>();
      for (const asp of reviewAspects) {
        aspectMentionCountByReview.set(
          asp.reviewId,
          (aspectMentionCountByReview.get(asp.reviewId) ?? 0) + 1,
        );
      }
      const scoringReviews: ScoringReviewInput[] = acceptedNormalized.map((item) => {
        const quality = qualityByPersistedId.get(item.id) ?? {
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
          textWordCount: `${item.review.title ?? ''} ${item.review.text ?? ''}`
            .split(/\s+/)
            .filter(Boolean).length,
          aspectMentionCount: aspectMentionCountByReview.get(item.id) ?? 0,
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

      this.store.mutateLocalState((state) => {
        state.truthScores.push({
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
        });

        state.scoreSnapshots.push({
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
        });

        const j = state.analysisJobs.find((row) => row.id === jobId);
        if (j) {
          j.collected_review_count = rawItems.length;
          j.qualified_review_count = scoreResult.qualifiedReviewCount;
          j.rejected_review_count = rejectedCount;
        }

        for (const exec of intelligence.executions) {
          state.usageLedger.push({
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
          });
        }
      });

      if (job.mode !== 'sample') {
        await this.budgetQuota.recordLiveUsage({
          userId: job.user_id,
          analysisJobId: jobId,
          provider: scrapingProvider.name,
          reviewsCount: rawItems.length,
          estimatedCostUsd: run.estimatedCostUsd ?? 0,
          actualCostUsd: finalStatus.actualCostUsd,
        });
      }

      // PARTIAL when the scrape was empty or nothing was accepted after normalization.
      const finalJobStatus = resolveFinalJobStatus(rawItems.length, acceptedNormalized.length);
      this.transitionJob(jobId, finalJobStatus, 100);
      const issue =
        finalJobStatus === 'PARTIAL'
          ? summarizeScrapingIssue({
              rawItems,
              acceptedReviewCount: acceptedNormalized.length,
            })
          : null;
      this.store.mutateLocalState((state) => {
        const j = state.analysisJobs.find((row) => row.id === jobId);
        if (j) {
          j.error_code = issue?.errorCode ?? null;
          j.error_message = issue?.errorMessage ?? null;
        }
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Pipeline execution error';
      this.logger.error('Analysis pipeline failed', {
        job_id: jobId,
        error_code: 'PIPELINE_FAILED',
        errorMessage: msg,
      });

      this.store.mutateLocalState((state) => {
        // Remove rows created by this failed attempt so they cannot leak into a
        // later reuse/report as unanalysed evidence. Reviews also referenced by
        // an earlier successful analysis job are preserved via their remaining
        // quality-check rows.
        state.reviewQualityChecks = state.reviewQualityChecks.filter(
          (q) => q.analysis_job_id !== jobId,
        );
        const referencedReviewIds = new Set(state.reviewQualityChecks.map((q) => q.review_id));
        if (newlyCreatedReviewIds.size > 0) {
          state.reviews = state.reviews.filter(
            (review) => !newlyCreatedReviewIds.has(review.id) || referencedReviewIds.has(review.id),
          );
        }
        const failedAnalysisIds = new Set(
          state.reviewAnalyses.filter((a) => a.analysis_job_id === jobId).map((a) => a.id),
        );
        const failedTruthScoreIds = new Set(
          state.truthScores.filter((t) => t.analysis_job_id === jobId).map((t) => t.id),
        );
        state.reviewAspects = state.reviewAspects.filter(
          (ra) => !failedAnalysisIds.has(ra.review_analysis_id),
        );
        state.reviewAnalyses = state.reviewAnalyses.filter((a) => a.analysis_job_id !== jobId);
        state.productAspectSummaries = state.productAspectSummaries.filter(
          (p) => p.analysis_job_id !== jobId,
        );
        state.productInsights = state.productInsights.filter((i) => i.analysis_job_id !== jobId);
        state.scoreSnapshots = state.scoreSnapshots.filter(
          (s) => !failedTruthScoreIds.has(s.truth_score_id),
        );
        state.truthScores = state.truthScores.filter((t) => t.analysis_job_id !== jobId);
        state.usageLedger = state.usageLedger.filter(
          (u) => !(u.analysis_job_id === jobId && u.resource_type === 'ai_inference'),
        );

        const j = state.analysisJobs.find((row) => row.id === jobId);
        if (j && !isTerminalStatus(j.status as JobStatus)) {
          j.status = 'FAILED';
          j.error_code = 'PIPELINE_FAILED';
          j.error_message = msg;
          j.collected_review_count = 0;
          j.qualified_review_count = 0;
          j.rejected_review_count = 0;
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
        'BYOK mode is retired; live scraping uses server-managed Apify actor or browser execution.',
      );
    }

    if (hasLiveApifyConfig(this.store.config)) {
      return this.getApifyProvider();
    }

    if (hasLiveStagehandConfig(this.store.config) || this.stagehandFixtureOrigin) {
      return (await this.getStagehandModule()).provider;
    }

    if (hasLiveBrowserConfig(this.store.config)) {
      return (await this.getBrowserModule()).provider;
    }

    if (this.store.config.NODE_ENV !== 'test') {
      throw new Error(
        'Live collection requires SCRAPING_PROVIDER=apify (with APIFY_ACTOR_SERVICE_URL), SCRAPING_PROVIDER=stagehand (with STAGEHAND_ENABLED=true), or SCRAPING_PROVIDER=browser (with BROWSER_ENABLED=true); refusing silent fallback to sample fixtures.',
      );
    }
    // Test-only fixture fallback when no live browser configuration is present
    return new FixtureScrapingProvider(resolveFixturesDir());
  }

  resolveAIProvider(sampleMode = false): AIProvider {
    return resolvePipelineAIProvider(this.store.config, undefined, { sampleMode });
  }

  private getJobOrThrow(jobId: string) {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new Error(`Analysis job not found: ${jobId}`);
    }
    return job;
  }

  private isJobCancelled(jobId: string): boolean {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    return !job || job.status === 'CANCELLED';
  }

  private transitionJob(jobId: string, nextStatus: JobStatus, progress: number): void {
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

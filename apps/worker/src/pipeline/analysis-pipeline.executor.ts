import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FallbackAIProvider,
  GeminiAIProvider,
  MockAIProvider,
  OpenAICompatibleAIProvider,
  ProductIntelligencePipeline,
  type AIProvider,
} from '@producttruth/ai-contracts';
import {
  hasFallbackAIConfig,
  hasLiveAIConfig,
  hasLiveApifyConfig,
  hasLiveBrowserConfig,
  hasLiveStagehandConfig,
  type AppConfig,
} from '@producttruth/config';
import type {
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
  getMetricsRegistry,
  type ObservabilityMetricsRegistry,
  type StructuredLogger,
} from '@producttruth/logger';
import { calculateTruthScore, type ScoringReviewInput } from '@producttruth/scoring-engine';
import {
  createReviewNormalizer,
  FixtureScrapingProvider,
  ReviewQualityEngine,
  type ScrapingProvider,
} from '@producttruth/scraping-contracts';
import type { AnalysisMode, JobStatus, Marketplace } from '@producttruth/shared-contracts';
import type { WorkerBrowserModuleContext } from '../browser/browser.module.js';
import {
  assertValidJobTransition,
  isRecoverableMidFlightStatus,
  isTerminalStatus,
} from './job-state-machine.js';
import type { IPipelineExecutionBackend } from './pipeline-backend.interface.js';
import {
  createApifyScrapingProvider,
  extractProductMetadataFromRawItems,
  resolveScrapingPollPolicy,
  summarizeScrapingIssue,
  waitForScrapingRunStatus,
} from './scraping-support.js';
import { syncReviewsToHuggingFace } from './hf-review-archive.js';

function resolveFixturesDir(): string {
  const candidates = [resolve(process.cwd(), 'fixtures'), resolve(process.cwd(), '../../fixtures')];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]!;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function buildConfiguredFallbackProvider(config: AppConfig): AIProvider | null {
  if (config.AI_FALLBACK_PROVIDER === 'none') {
    return null;
  }
  if (!hasFallbackAIConfig(config)) {
    throw new Error(
      `AI_FALLBACK_PROVIDER=${config.AI_FALLBACK_PROVIDER} is configured without credentials; refusing silent mock fallback.`,
    );
  }
  if (config.AI_FALLBACK_PROVIDER === 'openai' || config.AI_FALLBACK_PROVIDER === 'tokenrouter') {
    return new OpenAICompatibleAIProvider({
      providerId: `${config.AI_FALLBACK_PROVIDER}-fallback`,
      apiKey: config.AI_FALLBACK_API_KEY || config.OPENAI_API_KEY,
      baseUrl: config.AI_FALLBACK_BASE_URL || config.OPENAI_BASE_URL,
      model: config.AI_FALLBACK_MODEL || config.AI_MODEL,
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
    });
  }
  if (config.AI_FALLBACK_PROVIDER === 'gemini') {
    return new GeminiAIProvider({
      apiKey: config.AI_FALLBACK_API_KEY || config.GEMINI_API_KEY,
      model: config.AI_FALLBACK_MODEL || 'gemini-2.5-flash',
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
    });
  }
  return null;
}

export function resolvePipelineAIProvider(
  config: AppConfig,
  metrics?: ObservabilityMetricsRegistry,
  options?: { sampleMode?: boolean },
): AIProvider {
  // Sample mode is explicitly labeled synthetic fixture data. Analyze it locally and
  // deterministically so sample reports stay fast and offline regardless of live AI latency.
  // Live collection jobs continue to require the configured live AI provider below.
  if (options?.sampleMode) {
    return new MockAIProvider();
  }

  if (config.AI_PROVIDER === 'mock') {
    if (config.APP_ENV === 'production' || config.NODE_ENV === 'production') {
      throw new Error(
        'AI_PROVIDER=mock is forbidden in production; configure tokenrouter, openai, or gemini.',
      );
    }
    return new MockAIProvider();
  }

  if (!hasLiveAIConfig(config)) {
    throw new Error(
      `AI_PROVIDER=${config.AI_PROVIDER} requires live credentials; refusing silent MockAIProvider fallback.`,
    );
  }

  let primary: AIProvider;
  if (config.AI_PROVIDER === 'openai' || config.AI_PROVIDER === 'tokenrouter') {
    primary = new OpenAICompatibleAIProvider({
      providerId: config.AI_PROVIDER,
      apiKey: config.OPENAI_API_KEY,
      baseUrl: config.OPENAI_BASE_URL,
      model: config.AI_MODEL,
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
    });
  } else {
    primary = new GeminiAIProvider({
      apiKey: config.GEMINI_API_KEY,
      model: config.AI_MODEL,
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
    });
  }

  const fallback = buildConfiguredFallbackProvider(config);
  if (!fallback) {
    return primary;
  }

  return new FallbackAIProvider({
    primary,
    fallback,
    onFallback: () => metrics?.recordAIFallback(),
  });
}

export function isNonRetryablePipelineError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    /BYOK mode is retired/i.test(msg) ||
    /Analysis job not found/i.test(msg) ||
    /Product listing not found/i.test(msg) ||
    /Product not found/i.test(msg) ||
    /Invalid URL|Unsupported.*domain|Unsafe URL|SSRF/i.test(msg) ||
    /ACCESS_BLOCKED|CAPTCHA|LOGIN_REQUIRED/i.test(msg) ||
    /refusing silent MockAIProvider fallback|AI_PROVIDER=mock is forbidden/i.test(msg)
  );
}

export function resolveFinalJobStatus(
  rawItemCount: number,
  acceptedReviewCount: number,
): JobStatus {
  return rawItemCount === 0 || acceptedReviewCount === 0 ? 'PARTIAL' : 'COMPLETED';
}

export interface ExecuteAnalysisPipelineParams {
  analysisJobId: string;
  backend: IPipelineExecutionBackend;
  config: AppConfig;
  logger: StructuredLogger;
  getBrowserModule: () => Promise<WorkerBrowserModuleContext>;
  getStagehandModule?: () => Promise<{ provider: ScrapingProvider }>;
  hasBrowserFixtureOverride?: boolean;
  attempt?: number;
  maxAttempts?: number;
  metrics?: ObservabilityMetricsRegistry;
  /** Optional test-only scraping provider override. */
  scrapingProviderOverride?: ScrapingProvider;
  /**
   * Optional test-only fault injection hook executed between pipeline phases
   * to test crash recovery and retry exhaustion deterministically.
   */
  onStageReached?: (stage: JobStatus) => Promise<void> | void;
}

export interface ExecuteAnalysisPipelineResult {
  analysisJobId: string;
  skipped: boolean;
  status: JobStatus;
  collectedReviewCount?: number;
  qualifiedReviewCount?: number;
}

export async function executeAnalysisPipeline(
  params: ExecuteAnalysisPipelineParams,
): Promise<ExecuteAnalysisPipelineResult> {
  const { analysisJobId: jobId, backend, config, logger } = params;
  const attempt = params.attempt ?? 1;
  const maxAttempts = params.maxAttempts ?? 1;
  const metrics = params.metrics ?? getMetricsRegistry('worker');

  const job = await backend.getAnalysisJob(jobId);
  if (!job) {
    throw new Error(`Analysis job not found: ${jobId}`);
  }

  if (isTerminalStatus(job.status as JobStatus)) {
    return {
      analysisJobId: jobId,
      skipped: true,
      status: job.status as JobStatus,
      collectedReviewCount: job.collected_review_count,
      qualifiedReviewCount: job.qualified_review_count,
    };
  }

  const transitionJob = async (
    nextStatus: JobStatus,
    progress: number,
    options?: { allowRecoveryReset?: boolean },
  ): Promise<void> => {
    const current = await backend.getAnalysisJob(jobId);
    if (!current) return;
    if (isTerminalStatus(current.status as JobStatus)) {
      return;
    }
    if (
      options?.allowRecoveryReset &&
      nextStatus === 'VALIDATING' &&
      isRecoverableMidFlightStatus(current.status as JobStatus)
    ) {
      logger.warn('Recovering interrupted mid-flight analysis job back to VALIDATING', {
        job_id: jobId,
        previous_status: current.status,
        attempt,
      });
    } else {
      assertValidJobTransition(current.status as JobStatus, nextStatus);
    }

    await backend.updateAnalysisJob(jobId, {
      status: nextStatus,
      progress,
      error_code: null,
      error_message: null,
      ...(!current.started_at && nextStatus !== 'QUEUED'
        ? { started_at: new Date().toISOString() }
        : {}),
      ...(isTerminalStatus(nextStatus) ? { completed_at: new Date().toISOString() } : {}),
    });

    if (params.onStageReached) {
      await params.onStageReached(nextStatus);
    }
  };

  const isJobCancelled = async (): Promise<boolean> => {
    const current = await backend.getAnalysisJob(jobId);
    return !current || current.status === 'CANCELLED';
  };

  try {
    await transitionJob('VALIDATING', 10, { allowRecoveryReset: true });

    const listing = await backend.getProductListing(job.product_listing_id);
    if (!listing) {
      throw new Error(`Product listing not found: ${job.product_listing_id}`);
    }
    const product = await backend.getProduct(listing.product_id);
    if (!product) {
      throw new Error(`Product not found: ${listing.product_id}`);
    }

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('SCRAPING', 25);

    const resolveScrapingProvider = async (mode: AnalysisMode): Promise<ScrapingProvider> => {
      if (mode === 'sample') {
        return new FixtureScrapingProvider(resolveFixturesDir());
      }
      if (mode === 'byok') {
        throw new Error(
          'BYOK mode is retired; live scraping uses server-managed Apify actor or browser execution.',
        );
      }
      if (hasLiveApifyConfig(config)) {
        return createApifyScrapingProvider(config);
      }
      if (hasLiveStagehandConfig(config)) {
        if (params.getStagehandModule) {
          return (await params.getStagehandModule()).provider;
        }
        const { createStagehandModule } = await import('../stagehand/stagehand.module.js');
        return createStagehandModule(config).provider;
      }
      if (hasLiveBrowserConfig(config) || params.hasBrowserFixtureOverride) {
        return (await params.getBrowserModule()).provider;
      }
      if (config.NODE_ENV !== 'test') {
        throw new Error(
          'Live collection requires SCRAPING_PROVIDER=apify with APIFY_ACTOR_SERVICE_URL (or legacy SCRAPING_PROVIDER=browser with BROWSER_ENABLED=true); refusing silent fallback to 22-review sample fixtures.',
        );
      }
      return new FixtureScrapingProvider(resolveFixturesDir());
    };

    const scrapingProvider =
      params.scrapingProviderOverride ?? (await resolveScrapingProvider(job.mode as AnalysisMode));
    const adminBrowserVis = backend.getAdminBrowserVisibility
      ? await backend.getAdminBrowserVisibility(job.user_id, jobId)
      : { isAdmin: false, showVisibleWindow: false };
    const effectiveMaxReviews =
      scrapingProvider.name === 'hermes-browser'
        ? Math.max(1, Math.min(job.requested_review_limit, config.BROWSER_MAX_REVIEWS_PER_PRODUCT))
        : scrapingProvider.name === 'apify'
          ? Math.max(1, Math.min(job.requested_review_limit, config.APIFY_MAX_REVIEWS_PER_PRODUCT))
          : job.requested_review_limit;
    const scrapeStartedAt = Date.now();
    const run = await scrapingProvider.start({
      marketplace: listing.marketplace,
      countryCode: listing.country_code,
      productExternalId: listing.external_product_id,
      canonicalUrl: listing.canonical_url,
      maxReviews: effectiveMaxReviews,
      idempotencyKey: job.idempotency_key,
      ...(scrapingProvider.name === 'hermes-browser'
        ? {
            headlessOverride:
              adminBrowserVis.isAdmin &&
              adminBrowserVis.showVisibleWindow &&
              config.NODE_ENV !== 'test'
                ? false
                : config.BROWSER_HEADLESS,
            captureScreenshots: adminBrowserVis.isAdmin && config.NODE_ENV !== 'test',
            metadata: { analysisJobId: jobId },
          }
        : {}),
    });

    const scrapingJobId = backend.newId();
    const now = new Date().toISOString();
    const browserMod =
      scrapingProvider.name === 'hermes-browser' ? await params.getBrowserModule() : null;
    const browserDetails = browserMod?.provider.getRunDetails(run.runId);
    if (browserMod) {
      metrics.setActiveBrowserSessions(browserMod.resourceManager.activeCount);
    }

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
        scrapingProvider.name === 'hermes-browser'
          ? config.BROWSER_PROVIDER
          : scrapingProvider.name === 'stagehand'
            ? config.STAGEHAND_BROWSER_PROVIDER
            : null,
      current_page_number: browserDetails?.checkpoints.length ?? 0,
      failed_review_count: browserDetails?.invalidRecords.length ?? 0,
      blocked_reason: browserDetails?.blockedReason ?? null,
      stagehand_version:
        scrapingProvider.name === 'hermes-browser'
          ? 'hermes-cdp-1.0.0'
          : scrapingProvider.name === 'stagehand'
            ? '4.5.0'
            : null,
      created_at: now,
      updated_at: now,
    };
    const scrapingRunRow: ScrapingRunRow = {
      id: backend.newId(),
      scraping_job_id: scrapingJobId,
      provider: scrapingProvider.name,
      actor_id: run.actorId,
      actor_run_id: run.runId,
      dataset_id: run.datasetId,
      actor_status: run.status,
      attempt_number: attempt,
      started_at: run.startedAt,
      finished_at: run.status === 'SUCCEEDED' || run.status === 'FAILED' ? now : null,
      estimated_cost: run.estimatedCostUsd,
      actual_cost:
        run.provider === 'fixture' ||
        run.provider === 'apify' ||
        run.provider === 'hermes-browser' ||
        run.provider === 'stagehand'
          ? 0
          : null,
      currency: 'USD',
      error_code: browserDetails?.status === 'BLOCKED' ? 'ACCESS_BLOCKED' : null,
      error_message: browserDetails?.blockedReason ?? null,
      created_at: now,
    };
    const browserSessionRowId = backend.newId();
    const browserSessionRow: BrowserSessionRow | undefined = browserDetails
      ? {
          id: browserSessionRowId,
          scraping_job_id: scrapingJobId,
          browser_provider: config.BROWSER_PROVIDER,
          provider_session_id: null,
          state: browserDetails.status === 'BLOCKED' ? 'FAILED' : 'CLOSED',
          started_at: run.startedAt,
          last_active_at: now,
          closed_at: now,
          failure_reason: browserDetails.blockedReason ?? null,
          created_at: now,
        }
      : undefined;
    const browserRunRow: BrowserRunRow | undefined = browserDetails
      ? {
          id: backend.newId(),
          scraping_job_id: scrapingJobId,
          browser_session_id: browserSessionRowId,
          marketplace: listing.marketplace,
          adapter_version: 'v1.0.0',
          extraction_version: 'v1.0.0',
          status: browserDetails.status,
          pages_processed: browserDetails.metrics.pagesProcessed,
          reviews_extracted: browserDetails.metrics.reviewsExtracted,
          reviews_validated: browserDetails.metrics.reviewsValidated,
          browser_startup_ms: browserDetails.metrics.browserStartupMs,
          navigation_ms: browserDetails.metrics.navigationMs,
          extract_ms: browserDetails.metrics.extractMs,
          observe_ms: browserDetails.metrics.observeMs,
          model_tokens_total: browserDetails.metrics.modelTokensTotal,
          blocked_reason: browserDetails.blockedReason ?? null,
          created_at: now,
        }
      : undefined;
    const checkpointRows: ScrapingPageCheckpointRow[] = (browserDetails?.checkpoints ?? []).map(
      (cp) => ({
        id: backend.newId(),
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

    await backend.persistScrapingTelemetry({
      scrapingJob: scrapingJobRow,
      scrapingRun: scrapingRunRow,
      browserSession: browserSessionRow,
      browserRun: browserRunRow,
      checkpoints: checkpointRows,
    });

    const pollResult = await waitForScrapingRunStatus({
      provider: scrapingProvider,
      runId: run.runId,
      config,
      isCancelled: isJobCancelled,
    });
    if (pollResult.cancelled) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    const finalStatus = pollResult.status;

    metrics.recordScrapingRun(
      Date.now() - scrapeStartedAt,
      browserDetails?.status === 'BLOCKED'
        ? 'BLOCKED'
        : finalStatus.status === 'SUCCEEDED'
          ? 'SUCCEEDED'
          : 'FAILED',
    );

    if (pollResult.timedOut) {
      const timeoutMs = resolveScrapingPollPolicy(scrapingProvider.name, config).timeoutMs;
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

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('INGESTING', 45);

    const rawItems: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    do {
      const page = await scrapingProvider.getDatasetItems(finalStatus.datasetId, cursor);
      rawItems.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    const rawJsonPayload = JSON.stringify(rawItems);
    const rawFileId = backend.newId();
    const rawStoragePath = `${listing.marketplace}/${listing.external_product_id}/${jobId}.json`;
    const isSample = scrapingProvider.name === 'fixture' || job.mode === 'sample';
    const rawFileRow: RawDatasetFileRow = {
      id: rawFileId,
      scraping_run_id: scrapingRunRow.id,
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

    await backend.insertRawDatasetFile(rawFileRow, rawJsonPayload);

    const rawProductMeta = extractProductMetadataFromRawItems(rawItems);
    if (rawProductMeta.productName || rawProductMeta.brand || rawProductMeta.category) {
      if (rawProductMeta.category) {
        product.category = rawProductMeta.category;
      }
      await backend.updateProductMetadata(product.id, {
        ...(rawProductMeta.productName ? { name: rawProductMeta.productName } : {}),
        ...(rawProductMeta.brand ? { brand: rawProductMeta.brand } : {}),
        ...(rawProductMeta.category ? { category: rawProductMeta.category } : {}),
        updated_at: new Date().toISOString(),
      });
    }

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('NORMALIZING', 60);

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

      acceptedNormalized.push({
        id: backend.newId(),
        contentHash: outcome.contentHash,
        review: outcome.review,
      });
    }

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('DEDUPLICATING', 70);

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

    const deduped = await backend.upsertReviewsIdempotently(listing.id, candidateReviewRows);
    const qualityRowsToPersist: ReviewQualityCheckRow[] = [];
    const qualityReviewIds = new Set<string>();

    for (const item of acceptedNormalized) {
      const originalId = item.id;
      const persistedId = deduped.idMap.get(originalId) ?? originalId;
      item.id = persistedId;
      const quality = assessments.get(originalId) ?? assessments.get(persistedId);
      if (quality && !qualityReviewIds.has(persistedId)) {
        qualityReviewIds.add(persistedId);
        qualityRowsToPersist.push({
          id: backend.newId(),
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

    if (!isSample && acceptedNormalized.length > 0) {
      try {
        const archive = await syncReviewsToHuggingFace(config, {
          platform: listing.marketplace,
          productId: listing.external_product_id,
          productTitle: rawProductMeta.productName ?? product.name,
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
          logger.info('Archived reviews to Hugging Face dataset', {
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
        logger.error('Hugging Face review archive failed', {
          job_id: jobId,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('ANALYZING', 82);

    const aiProvider = resolvePipelineAIProvider(config, metrics, {
      sampleMode: job.mode === 'sample',
    });
    const intelligence = new ProductIntelligencePipeline(aiProvider);

    const qualityByReviewId = new Map(qualityRowsToPersist.map((q) => [q.review_id, q]));
    const intelligenceInputs = acceptedNormalized.map((item) => {
      const q = qualityByReviewId.get(item.id) ?? {
        classification: 'QUALIFIED' as const,
        reason_codes: [] as string[],
      };
      return {
        id: item.id,
        title: item.review.title,
        text: item.review.text,
        rating: item.review.rating,
        ratingScale: item.review.ratingScale,
        reviewDate: item.review.reviewDate,
        verifiedPurchase: item.review.verifiedPurchase ?? null,
        helpfulVotes: item.review.helpfulVotes ?? null,
        qualityClassification: q.classification as
          | 'QUALIFIED'
          | 'LOW_INFORMATION'
          | 'DUPLICATE'
          | 'INVALID'
          | 'SUSPICIOUS_PATTERN'
          | 'UNCERTAIN',
        qualityReasonCodes: q.reason_codes,
      };
    });

    const sentiments = await intelligence.runSentimentAnalysis(intelligenceInputs);
    const latestProduct: ProductRow = (await backend.getProduct(product.id)) ?? product;
    const { reviewAspects, aspectSummaries } = await intelligence.runAspectExtraction(
      intelligenceInputs,
      latestProduct.category,
    );
    const suspicious = intelligence.detectSuspiciousPatterns(intelligenceInputs);

    const referenceDateIso = new Date().toISOString();
    const trends = intelligence.analyzeTrends(intelligenceInputs, sentiments, referenceDateIso, 90);
    const insights = intelligence.buildEvidenceInsights({
      aspectSummaries,
      reviewAspects,
      suspiciousReport: suspicious,
      trendReport: trends,
    });

    const analysisIdByReview = new Map<string, string>();
    const reviewAnalysisRows: ReviewAnalysisRow[] = sentiments.map((s) => {
      const analysisId = backend.newId();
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
        id: backend.newId(),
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
      id: backend.newId(),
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
      id: backend.newId(),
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

    if (await isJobCancelled()) {
      return { analysisJobId: jobId, skipped: true, status: 'CANCELLED' };
    }
    await transitionJob('SCORING', 92);

    const sentimentMap = new Map(sentiments.map((s) => [s.reviewId, s]));
    const aspectMentionCountByReview = new Map<string, number>();
    for (const asp of reviewAspects) {
      aspectMentionCountByReview.set(
        asp.reviewId,
        (aspectMentionCountByReview.get(asp.reviewId) ?? 0) + 1,
      );
    }
    const scoringReviews: ScoringReviewInput[] = acceptedNormalized.map((item) => {
      const quality = qualityByReviewId.get(item.id) ?? {
        classification: 'QUALIFIED' as const,
        quality_score: 70,
      };
      const sent = sentimentMap.get(item.id);
      return {
        reviewId: item.id,
        rating: item.review.rating ?? null,
        ratingScale: item.review.ratingScale ?? 5,
        reviewDate: item.review.reviewDate ?? null,
        hasText: Boolean(item.review.text || item.review.title),
        hasProvenance: Boolean(item.review.rawPayloadReference),
        qualityClassification:
          quality.classification as ScoringReviewInput['qualityClassification'],
        qualityScore: quality.quality_score,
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
    const truthScoreId = backend.newId();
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
      id: backend.newId(),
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
      id: backend.newId(),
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

    await backend.persistIntelligenceAndTruthScore({
      analysisJobId: jobId,
      productId: product.id,
      qualityChecks: qualityRowsToPersist,
      reviewAnalyses: reviewAnalysisRows,
      reviewAspects: reviewAspectRows,
      aspectSummaries: aspectSummaryRows,
      insights: insightRows,
      truthScore: truthScoreRow,
      scoreSnapshot: scoreSnapshotRow,
      usageEntries: usageLedgerRows,
    });

    await backend.updateAnalysisJob(jobId, {
      collected_review_count: rawItems.length,
      qualified_review_count: scoreResult.qualifiedReviewCount,
      rejected_review_count: rejectedCount,
    });

    if (job.mode !== 'sample') {
      await backend.recordLiveUsage({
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
    await transitionJob(finalJobStatus, 100);
    if (finalJobStatus === 'PARTIAL') {
      const issue = summarizeScrapingIssue({
        rawItems,
        acceptedReviewCount: acceptedNormalized.length,
      });
      if (issue) {
        await backend.updateAnalysisJob(jobId, {
          error_code: issue.errorCode,
          error_message: issue.errorMessage,
        });
      }
    }

    return {
      analysisJobId: jobId,
      skipped: false,
      status: finalJobStatus,
      collectedReviewCount: rawItems.length,
      qualifiedReviewCount: scoreResult.qualifiedReviewCount,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Pipeline execution error';
    if (/Supabase|Storage upload|database|PGRST|row-level security/i.test(msg)) {
      metrics.recordSupabasePersistenceError('pipeline_execution');
    }
    const permanent = isNonRetryablePipelineError(error) || attempt >= maxAttempts;

    logger.error('Analysis pipeline failed', {
      job_id: jobId,
      attempt,
      max_attempts: maxAttempts,
      permanent,
      error_code: 'PIPELINE_FAILED',
      errorMessage: msg,
    });

    try {
      const current = await backend.getAnalysisJob(jobId);
      if (current && !isTerminalStatus(current.status as JobStatus)) {
        if (permanent) {
          await backend.updateAnalysisJob(jobId, {
            status: 'FAILED',
            error_code: 'PIPELINE_FAILED',
            error_message: msg,
            completed_at: new Date().toISOString(),
          });
        } else {
          await backend.updateAnalysisJob(jobId, {
            error_code: 'PIPELINE_RETRYING',
            error_message: `Attempt ${attempt}/${maxAttempts} failed: ${msg}`,
          });
        }
      }
    } catch (updateErr) {
      logger.error('Failed to persist failure status for analysis job', {
        job_id: jobId,
        errorMessage: updateErr instanceof Error ? updateErr.message : String(updateErr),
      });
    }

    throw error;
  }
}

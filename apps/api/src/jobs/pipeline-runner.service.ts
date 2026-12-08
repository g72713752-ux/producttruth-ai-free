import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  GeminiAIProvider,
  MockAIProvider,
  OpenAICompatibleAIProvider,
  ProductIntelligencePipeline,
  type AIProvider,
} from '@producttruth/ai-contracts';
import { hasLiveAIConfig, hasLiveApifyConfig } from '@producttruth/config';
import { createLogger } from '@producttruth/logger';
import { calculateTruthScore, type ScoringReviewInput } from '@producttruth/scoring-engine';
import {
  ActorConfigRegistry,
  ApifyScrapingProvider,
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
import { decryptSecret, sha256Hex } from '../common/crypto';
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
export class PipelineRunnerService {
  private readonly logger = createLogger({ service: 'api-pipeline-runner' });
  private bullQueue: Queue | null = null;

  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
  ) {
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      this.bullQueue = new Queue(QUEUE_NAMES.PRODUCT_SCRAPE, {
        connection: { url: this.store.config.REDIS_URL },
      });
    }
  }

  async enqueueAnalysisJob(jobId: string): Promise<void> {
    if (this.bullQueue) {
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

      const scrapingProvider = this.resolveScrapingProvider(job.user_id, job.mode as AnalysisMode);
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
          created_at: now,
          updated_at: now,
        });
        state.scrapingRuns.push({
          id: this.store.newId(),
          scraping_job_id: scrapingJobId,
          provider: scrapingProvider.name,
          actor_id: run.actorId,
          actor_run_id: run.runId,
          dataset_id: run.datasetId,
          actor_status: run.status,
          attempt_number: 1,
          started_at: run.startedAt,
          finished_at: run.status === 'SUCCEEDED' ? now : null,
          estimated_cost: run.estimatedCostUsd,
          actual_cost: run.provider === 'fixture' ? 0 : null,
          currency: 'USD',
          error_code: null,
          error_message: null,
          created_at: now,
        });
      });

      // Poll if external Actor is still RUNNING (bounded polling fallback)
      let finalStatus = await scrapingProvider.getRunStatus(run.runId);
      let pollAttempts = 0;
      while (
        (finalStatus.status === 'READY' || finalStatus.status === 'RUNNING') &&
        pollAttempts < 30
      ) {
        if (this.isJobCancelled(jobId)) {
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

      this.store.mutateLocalState((state) => {
        state.rawDatasetFiles.push({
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
        });

        // Update product metadata if supplied by dataset items
        const firstWithMeta = rawItems.find((item) => typeof item.productName === 'string');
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

      this.store.mutateLocalState((state) => {
        // Persist accepted reviews idempotently (upsert by source_review_id or content_hash)
        for (const item of acceptedNormalized) {
          const existing = state.reviews.find(
            (r) =>
              r.product_listing_id === listing.id &&
              ((item.review.reviewId && r.source_review_id === item.review.reviewId) ||
                r.content_hash === item.contentHash),
          );
          const persistedId = existing ? existing.id : item.id;
          if (!existing) {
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

      if (this.isJobCancelled(jobId)) return;
      this.transitionJob(jobId, 'ANALYZING', 82);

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
      const latestProduct =
        this.store.readLocalState().products.find((p) => p.id === product.id) ?? product;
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

      this.store.mutateLocalState((state) => {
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
      this.transitionJob(jobId, finalJobStatus, 100);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Pipeline execution error';
      this.logger.error('Analysis pipeline failed', {
        job_id: jobId,
        error_code: 'PIPELINE_FAILED',
        errorMessage: msg,
      });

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

  private resolveScrapingProvider(userId: string, mode: AnalysisMode): ScrapingProvider {
    if (mode === 'sample') {
      return new FixtureScrapingProvider(resolveFixturesDir());
    }

    if (mode === 'byok') {
      const state = this.store.readLocalState();
      const cred = state.apiCredentials.find((c) => c.user_id === userId && c.provider === 'apify');
      const encKey = this.store.config.CREDENTIALS_ENCRYPTION_KEY;
      if (!cred || !encKey) {
        throw new Error('BYOK Apify credential or encryption key is unavailable.');
      }
      const token = decryptSecret(
        {
          encryptedCredential: cred.encrypted_credential,
          keyIv: cred.key_iv,
          keyTag: cred.key_tag,
        },
        encKey,
      );
      return this.buildApifyProvider(token);
    }

    if (hasLiveApifyConfig(this.store.config)) {
      return this.buildApifyProvider(this.store.config.APIFY_API_TOKEN);
    }

    // Fallback to explicitly labeled FixtureScrapingProvider when Apify credentials are not configured
    return new FixtureScrapingProvider(resolveFixturesDir());
  }

  private buildApifyProvider(apiToken: string): ApifyScrapingProvider {
    const registry = new ActorConfigRegistry();
    if (this.store.config.APIFY_AMAZON_ACTOR_ID) {
      registry.register({
        marketplace: 'amazon',
        actorId: this.store.config.APIFY_AMAZON_ACTOR_ID,
        qualifiedVersion: 'configured',
        maxItemsPerRun: 100,
        buildActorInput: ({ canonicalUrl, maxReviews }) => ({
          productUrls: [{ url: canonicalUrl }],
          maxReviews,
        }),
      });
    }
    if (this.store.config.APIFY_FLIPKART_ACTOR_ID) {
      registry.register({
        marketplace: 'flipkart',
        actorId: this.store.config.APIFY_FLIPKART_ACTOR_ID,
        qualifiedVersion: 'configured',
        maxItemsPerRun: 100,
        buildActorInput: ({ canonicalUrl, maxReviews }) => ({
          productUrls: [{ url: canonicalUrl }],
          maxReviews,
        }),
      });
    }

    return new ApifyScrapingProvider({
      apiToken,
      registry,
      webhookUrl: `${this.store.config.PUBLIC_WEBHOOK_BASE_URL}/api/v1/webhooks/apify`,
    });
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

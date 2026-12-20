import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import {
  getMetricsRegistry,
  type ObservabilityMetricsRegistry,
  type StructuredLogger,
} from '@producttruth/logger';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { MarketplacePageType } from '../security/page.access-detector.js';
import { OfficialMem0SdkClient } from './mem0.client.js';
import {
  buildMem0Config,
  type Mem0RuntimeConfig,
  validateMem0RuntimeConfig,
} from './mem0.config.js';
import { Mem0SearchService } from './mem0.search.js';
import { Mem0TelemetryController, type Mem0CircuitState } from './mem0.telemetry.js';
import type {
  MemoryCandidateInput,
  RawMem0Client,
  ScrapingOutcomeRecord,
  UntrustedMemoryContext,
} from './mem0.types.js';
import { Mem0WriterService } from './mem0.writer.js';
import { Mem0FailureManager } from './mem0-failure.manager.js';
import { MemoryContextBuilder } from './memory-context.builder.js';
import {
  computeMemoryFingerprint,
  MemoryPromotionService,
  type CandidateVerificationChecks,
} from './memory-promotion.service.js';

export interface Mem0ObservabilitySummary {
  enabled: boolean;
  healthy: boolean;
  message: string;
  configIssues: string[];
  circuit: Mem0CircuitState | null;
  candidatesTotal: number;
  candidatesByState: Record<string, number>;
  marketplaceStats: {
    amazon: { candidates: number; verifiedOrActive: number; rejected: number };
    flipkart: { candidates: number; verifiedOrActive: number; rejected: number };
  };
}

export class Mem0ScrapingService {
  readonly runtime: Mem0RuntimeConfig;
  readonly telemetry: Mem0TelemetryController;
  readonly client: RawMem0Client | null;
  readonly search: Mem0SearchService | null;
  readonly writer: Mem0WriterService | null;
  readonly promotion: MemoryPromotionService;
  readonly failureManager: Mem0FailureManager | null;
  readonly configIssues: string[];

  constructor(params: {
    appConfig: AppConfig;
    logger?: StructuredLogger;
    metrics?: ObservabilityMetricsRegistry;
    supabase?: SupabaseClient<Database> | null;
    customClient?: RawMem0Client;
  }) {
    this.runtime = buildMem0Config(params.appConfig);
    this.configIssues = validateMem0RuntimeConfig(this.runtime, params.appConfig);
    const metrics = params.metrics ?? getMetricsRegistry('worker');

    this.telemetry = new Mem0TelemetryController({
      threshold: this.runtime.circuitBreakerThreshold,
      cooldownMs: this.runtime.circuitBreakerCooldownMs,
      maxRetries: this.runtime.maxRetries,
      metrics,
      logger: params.logger,
    });

    if (!this.runtime.enabled || (this.configIssues.length > 0 && !params.customClient)) {
      this.client = null;
      this.search = null;
      this.writer = null;
      this.promotion = new MemoryPromotionService(this.runtime, null, params.supabase, metrics);
      this.failureManager = null;
      return;
    }

    this.client = params.customClient ?? new OfficialMem0SdkClient(this.runtime);
    this.search = new Mem0SearchService(this.client, this.runtime, this.telemetry);
    this.writer = new Mem0WriterService(this.client, this.runtime, this.telemetry);
    this.promotion = new MemoryPromotionService(
      this.runtime,
      this.writer,
      params.supabase,
      metrics,
    );
    this.failureManager = new Mem0FailureManager(this.writer, this.promotion);
  }

  get isEnabledAndReady(): boolean {
    return Boolean(this.runtime.enabled && this.client && this.search && this.writer);
  }

  /**
   * Non-blocking context retrieval before extraction.
   * Never crashes scraping if Mem0 or Supabase/TokenRouter is unreachable.
   */
  async retrieveExtractionContext(params: {
    marketplace: Marketplace;
    pageType: MarketplacePageType | string;
    fields?: string[];
  }): Promise<UntrustedMemoryContext> {
    if (!this.search) {
      return MemoryContextBuilder.build({
        marketplace: params.marketplace,
        pageType: params.pageType,
        ranked: [],
        mem0Available: false,
        degradedReason: this.runtime.enabled
          ? this.configIssues.join('; ') || 'Mem0 client unavailable'
          : 'Mem0 disabled',
      });
    }

    try {
      const ranked = await this.search.searchRelevantMemories({
        marketplace: params.marketplace,
        pageType: params.pageType,
        task: `Extract verified ${params.marketplace} customer review fields on ${params.pageType}`,
        fields: params.fields ?? [
          'reviewCard',
          'title',
          'text',
          'rating',
          'date',
          'verifiedPurchase',
        ],
      });
      const metrics = getMetricsRegistry('worker');
      metrics.recordScrapingEffectiveness({ memoryHit: ranked.length > 0 });
      return MemoryContextBuilder.build({
        marketplace: params.marketplace,
        pageType: params.pageType,
        ranked,
        mem0Available: true,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const metrics = getMetricsRegistry('worker');
      metrics.recordScrapingEffectiveness({ memoryHit: false });
      return MemoryContextBuilder.build({
        marketplace: params.marketplace,
        pageType: params.pageType,
        ranked: [],
        mem0Available: false,
        degradedReason: reason,
      });
    }
  }

  /**
   * Records outcome safely; never allows Mem0 errors to break verified review persistence.
   */
  async recordExtractionOutcome(outcome: ScrapingOutcomeRecord): Promise<void> {
    const metrics = getMetricsRegistry('worker');
    const usedAssist = outcome.strategy === 'memory_assisted_selector';
    const selectorSucceeded = outcome.validated > 0 && outcome.selectorFailures === 0;

    metrics.recordScrapingEffectiveness({
      usedMemoryAssist: usedAssist,
      selectorSucceeded,
      acceptedCount: outcome.validated,
      rejectedCount: outcome.rejected,
      repeatedFailure: outcome.selectorFailures > 1,
    });

    if (!this.writer) {
      return;
    }

    try {
      if (outcome.validated > 0 && outcome.verifiedSelectorsUsed?.length) {
        const checks: CandidateVerificationChecks = {
          selectorSyntaxValid: true,
          pageExistenceVerified: true,
          marketplaceMatched: true,
          productIdentityVerified: true,
          fieldExtractionVerified: outcome.validated > 0,
          evidenceVerified: outcome.rejected < outcome.extracted || outcome.validated > 0,
        };

        for (const used of outcome.verifiedSelectorsUsed) {
          const candidateInput: MemoryCandidateInput = {
            marketplace: outcome.marketplace,
            pageType: String(outcome.pageType),
            memoryType: 'selector',
            fieldName: used.fieldName,
            selector: used.selector,
            strategyName: outcome.strategy,
            title: `${outcome.marketplace} ${used.fieldName} selector (${used.selector})`,
            description: `Extracted ${used.matchedCount} verified records on ${outcome.pageType} using ${outcome.strategy}.`,
            evidence: outcome.evidence ?? [
              `run:${outcome.scrapingJobId}`,
              `validated:${outcome.validated}`,
            ],
            sourceRunId: outcome.scrapingJobId,
            extractionVersion: outcome.extractionVersion,
          };
          await this.promotion.registerCandidate(candidateInput);
          const fp = computeMemoryFingerprint(candidateInput);
          await this.promotion.verifyAndPromote(fp, checks, outcome.scrapingJobId);
        }
      } else if (outcome.failureCategory && outcome.failureReason && this.failureManager) {
        await this.failureManager.recordDiagnosedFailure({
          marketplace: outcome.marketplace,
          pageType: String(outcome.pageType),
          category: 'SELECTOR_NOT_FOUND',
          rootCause: outcome.failureReason,
          attemptedRemediation: outcome.strategy,
          evidence: outcome.evidence ?? [`run:${outcome.scrapingJobId}`],
          sourceRunId: outcome.scrapingJobId,
        });
      }
    } catch {
      // Never propagate Mem0 write errors to callers expecting scraped review output
    }
  }

  async getObservabilitySummary(): Promise<Mem0ObservabilitySummary> {
    const candidates = this.promotion.listCandidates();
    const candidatesByState: Record<string, number> = {
      UNVERIFIED: 0,
      CANDIDATE: 0,
      TESTED: 0,
      VERIFIED: 0,
      ACTIVE: 0,
      REJECTED: 0,
    };
    const mkt = {
      amazon: { candidates: 0, verifiedOrActive: 0, rejected: 0 },
      flipkart: { candidates: 0, verifiedOrActive: 0, rejected: 0 },
    };

    for (const c of candidates) {
      candidatesByState[c.verificationStatus] = (candidatesByState[c.verificationStatus] ?? 0) + 1;
      const bucket = c.marketplace === 'flipkart' ? mkt.flipkart : mkt.amazon;
      bucket.candidates++;
      if (c.verificationStatus === 'VERIFIED' || c.verificationStatus === 'ACTIVE') {
        bucket.verifiedOrActive++;
      } else if (c.verificationStatus === 'REJECTED') {
        bucket.rejected++;
      }
    }

    const health = this.client
      ? await this.client.healthCheck()
      : {
          healthy: false,
          message: this.runtime.enabled
            ? this.configIssues.join('; ') || 'Mem0 client not initialized'
            : 'Mem0 disabled',
        };

    return {
      enabled: this.runtime.enabled,
      healthy: health.healthy,
      message: health.message,
      configIssues: [...this.configIssues],
      circuit: this.runtime.enabled ? this.telemetry.getCircuitState() : null,
      candidatesTotal: candidates.length,
      candidatesByState,
      marketplaceStats: mkt,
    };
  }
}

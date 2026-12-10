import { createHash } from 'node:crypto';
import type { StructuredLogger } from '@producttruth/logger';
import type {
  DatasetPage,
  ProviderHealth,
  ScrapingInput,
  ScrapingProvider,
  ScrapingRun,
  ScrapingRunStatus,
} from '@producttruth/scraping-contracts';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';
import type { StagehandDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
import {
  ExtractionOrchestrator,
  type OrchestratedExtractionResult,
} from '../extraction/extraction.orchestrator.js';
import { ExtractionFactory } from '../factories/extraction.factory.js';
import { BrowserHealthManager } from '../lifecycle/browser-health.manager.js';
import type { BrowserResourceManager } from '../lifecycle/browser-resource.manager.js';
import type { BrowserSessionManager } from '../lifecycle/browser-session.manager.js';
import type { Mem0ScrapingService } from '../memory/mem0.service.js';
import { UrlGuard } from '../security/url.guard.js';

interface StagehandStoredRun {
  runId: string;
  datasetId: string;
  input: ScrapingInput;
  status: ScrapingRunStatus['status'];
  startedAt: string;
  finishedAt: string | null;
  items: Record<string, unknown>[];
  result?: OrchestratedExtractionResult;
  errorMessage?: string;
  cancelled: boolean;
}

export class StagehandBrowserScrapingProvider implements ScrapingProvider {
  readonly name = 'stagehand';
  private readonly runs = new Map<string, StagehandStoredRun>();
  private readonly datasets = new Map<string, Record<string, unknown>[]>();
  private readonly orchestrator: ExtractionOrchestrator;

  constructor(
    private readonly config: StagehandRuntimeConfig,
    private readonly resourceManager: BrowserResourceManager,
    private readonly sessionManager: BrowserSessionManager,
    private readonly logger?: StructuredLogger,
    private readonly allowedFixtureOrigin?: string,
    private readonly mem0Service?: Mem0ScrapingService,
  ) {
    this.orchestrator = new ExtractionOrchestrator(config, sessionManager, logger, mem0Service);
  }

  async validateInput(input: ScrapingInput): Promise<void> {
    if (!input.canonicalUrl || !input.productExternalId) {
      throw new Error(
        'StagehandBrowserScrapingProvider: canonicalUrl and productExternalId are required.',
      );
    }
    UrlGuard.validateNavigationTarget(input.canonicalUrl, {
      allowedFixtureOrigin: this.allowedFixtureOrigin,
    });
    if (input.maxReviews < 1 || input.maxReviews > this.config.maxReviewsPerProduct) {
      throw new Error(
        `StagehandBrowserScrapingProvider: maxReviews must be between 1 and ${this.config.maxReviewsPerProduct}.`,
      );
    }
  }

  async start(
    input: ScrapingInput & { diagnostics?: StagehandDiagnosticCollector },
  ): Promise<ScrapingRun> {
    if (input.diagnostics) {
      await input.diagnostics.runStage('url_validation', () => this.validateInput(input));
    } else {
      await this.validateInput(input);
    }

    const hash = createHash('sha256')
      .update(`${input.marketplace}:${input.productExternalId}:${input.idempotencyKey}`)
      .digest('hex')
      .slice(0, 12);

    const runId = `sh-run-${hash}`;
    const datasetId = `sh-ds-${hash}`;
    const startedAt = new Date().toISOString();

    const storedRun: StagehandStoredRun = {
      runId,
      datasetId,
      input,
      status: 'RUNNING',
      startedAt,
      finishedAt: null,
      items: [],
      cancelled: false,
    };
    this.runs.set(runId, storedRun);
    this.datasets.set(datasetId, []);

    const adapter = ExtractionFactory.createAdapter(input.marketplace);

    try {
      const result = await this.orchestrator.run({
        scrapingJobId: runId,
        targetUrl: input.canonicalUrl,
        adapter,
        maxReviews: input.maxReviews,
        allowedFixtureOrigin: this.allowedFixtureOrigin,
        isCancelled: () => storedRun.cancelled,
        diagnostics: input.diagnostics,
      });

      const canonicalItems: Record<string, unknown>[] = result.reviews.map((r) => ({
        reviewId: r.candidate.reviewId,
        rating: r.candidate.rating,
        ratingScale: r.candidate.ratingScale,
        title: r.candidate.title,
        text: r.candidate.text,
        reviewDate: r.candidate.reviewDate,
        verifiedPurchase: r.candidate.verifiedPurchase,
        helpfulVotes: r.candidate.helpfulVotes,
        variant: r.candidate.variant,
        marketplace: input.marketplace,
        countryCode: input.countryCode,
        productExternalId: input.productExternalId,
        productName: result.product.title,
        brand: result.product.brand ?? null,
        category: result.product.category ?? 'electronics',
        sourceUrl: r.evidence.pageUrl,
        extractionEvidence: r.evidence,
        isSample: Boolean(this.allowedFixtureOrigin),
      }));

      storedRun.items = canonicalItems;
      storedRun.result = result;
      storedRun.finishedAt = new Date().toISOString();
      storedRun.status = result.status === 'BLOCKED' ? 'FAILED' : 'SUCCEEDED';
      if (result.blockedReason) {
        storedRun.errorMessage = result.blockedReason;
      }

      this.datasets.set(datasetId, canonicalItems);

      return {
        runId,
        provider: this.name,
        actorId: `stagehand-${this.config.browserProvider}-${adapter.adapterVersion}`,
        datasetId,
        status: storedRun.status,
        startedAt,
        estimatedCostUsd: 0,
      };
    } catch (error) {
      storedRun.status = storedRun.cancelled ? 'ABORTED' : 'FAILED';
      storedRun.finishedAt = new Date().toISOString();
      storedRun.errorMessage = error instanceof Error ? error.message : String(error);
      this.logger?.error('Stagehand browser scraping run failed', {
        scraping_job_id: runId,
        marketplace: input.marketplace,
        errorMessage: storedRun.errorMessage,
      });
      return {
        runId,
        provider: this.name,
        actorId: `stagehand-${this.config.browserProvider}-${adapter.adapterVersion}`,
        datasetId,
        status: storedRun.status,
        startedAt,
        estimatedCostUsd: 0,
      };
    }
  }

  async getRunStatus(runId: string): Promise<ScrapingRunStatus> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Stagehand run not found: ${runId}`);
    }
    return {
      runId,
      datasetId: run.datasetId,
      status: run.status,
      finishedAt: run.finishedAt,
      actualCostUsd: 0,
      currency: 'USD',
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    };
  }

  getRunDetails(runId: string): OrchestratedExtractionResult | undefined {
    return this.runs.get(runId)?.result;
  }

  async getDatasetItems(datasetId: string, cursor?: string): Promise<DatasetPage> {
    const items = this.datasets.get(datasetId);
    if (!items) {
      throw new Error(`Stagehand dataset not found: ${datasetId}`);
    }
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    const pageSize = 25;
    const slice = items.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;

    return {
      datasetId,
      items: slice,
      nextCursor: nextOffset < items.length ? String(nextOffset) : null,
      totalCount: items.length,
    };
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run) {
      run.cancelled = true;
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    const status = BrowserHealthManager.check(this.config, this.resourceManager);
    return {
      provider: this.name,
      healthy: status.healthy,
      message: status.message,
      checkedAt: status.checkedAt,
    };
  }
}

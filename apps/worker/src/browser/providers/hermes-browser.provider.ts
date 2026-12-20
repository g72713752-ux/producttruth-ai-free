import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { StructuredLogger } from '@producttruth/logger';
import type {
  DatasetPage,
  ProviderHealth,
  ScrapingInput,
  ScrapingProvider,
  ScrapingRun,
  ScrapingRunStatus,
} from '@producttruth/scraping-contracts';
import type { WorkerBrowserConfig } from '../config/browser.config.js';
import type { BrowserDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
import {
  ExtractionOrchestrator,
  type LiveBrowserTelemetrySnapshot,
  type OrchestratedExtractionResult,
} from '../extraction/extraction.orchestrator.js';
import { ExtractionFactory } from '../factories/extraction.factory.js';
import { BrowserHealthManager } from '../lifecycle/browser-health.manager.js';
import type { BrowserResourceManager } from '../lifecycle/browser-resource.manager.js';
import type { BrowserSessionManager } from '../lifecycle/browser-session.manager.js';
import type { Mem0ScrapingService } from '../memory/mem0.service.js';
import { UrlGuard } from '../security/url.guard.js';

interface HermesStoredRun {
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

export class HermesBrowserScrapingProvider implements ScrapingProvider {
  readonly name = 'hermes-browser';
  private readonly runs = new Map<string, HermesStoredRun>();
  private readonly datasets = new Map<string, Record<string, unknown>[]>();
  private readonly orchestrator: ExtractionOrchestrator;
  private liveTelemetry: LiveBrowserTelemetrySnapshot | null = null;
  private readonly recentTelemetry: LiveBrowserTelemetrySnapshot[] = [];
  private readonly previewFilePath = resolve(
    process.cwd(),
    '.local-data/admin-browser-preview.json',
  );

  constructor(
    private readonly config: WorkerBrowserConfig,
    private readonly resourceManager: BrowserResourceManager,
    private readonly sessionManager: BrowserSessionManager,
    private readonly logger?: StructuredLogger,
    private readonly allowedFixtureOrigin?: string,
    private readonly mem0Service?: Mem0ScrapingService,
  ) {
    this.orchestrator = new ExtractionOrchestrator(config, sessionManager, logger, mem0Service);
  }

  getLiveTelemetry(): LiveBrowserTelemetrySnapshot | null {
    if (this.liveTelemetry) return this.liveTelemetry;
    if (existsSync(this.previewFilePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.previewFilePath, 'utf8')) as {
          latest?: LiveBrowserTelemetrySnapshot | null;
        };
        return parsed.latest ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  getRecentTelemetry(): LiveBrowserTelemetrySnapshot[] {
    if (this.recentTelemetry.length > 0) return [...this.recentTelemetry];
    if (existsSync(this.previewFilePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.previewFilePath, 'utf8')) as {
          recent?: LiveBrowserTelemetrySnapshot[];
        };
        return Array.isArray(parsed.recent) ? parsed.recent : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  private recordTelemetrySnapshot(snapshot: LiveBrowserTelemetrySnapshot, persist: boolean): void {
    this.liveTelemetry = snapshot;
    const idx = this.recentTelemetry.findIndex(
      (item) => item.scrapingJobId === snapshot.scrapingJobId,
    );
    if (idx >= 0) {
      this.recentTelemetry[idx] = snapshot;
    } else {
      this.recentTelemetry.unshift(snapshot);
      if (this.recentTelemetry.length > 8) this.recentTelemetry.pop();
    }
    if (persist) {
      try {
        mkdirSync(dirname(this.previewFilePath), { recursive: true });
        writeFileSync(
          this.previewFilePath,
          JSON.stringify(
            {
              latest: this.liveTelemetry,
              recent: this.recentTelemetry,
            },
            null,
            2,
          ),
          'utf8',
        );
      } catch {
        // Non-fatal in read-only filesystems
      }
    }
  }

  async validateInput(input: ScrapingInput): Promise<void> {
    if (!input.canonicalUrl || !input.productExternalId) {
      throw new Error(
        'HermesBrowserScrapingProvider: canonicalUrl and productExternalId are required.',
      );
    }
    UrlGuard.validateNavigationTarget(input.canonicalUrl, {
      allowedFixtureOrigin: this.allowedFixtureOrigin,
    });
    if (input.maxReviews < 1 || input.maxReviews > this.config.maxReviewsPerProduct) {
      throw new Error(
        `HermesBrowserScrapingProvider: maxReviews must be between 1 and ${this.config.maxReviewsPerProduct}.`,
      );
    }
  }

  async start(
    input: ScrapingInput & { diagnostics?: BrowserDiagnosticCollector },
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

    const runId = `hb-run-${hash}`;
    const datasetId = `hb-ds-${hash}`;
    const startedAt = new Date().toISOString();

    const storedRun: HermesStoredRun = {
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
      const persistPreview = Boolean(input.captureScreenshots);
      const result = await this.orchestrator.run({
        scrapingJobId: runId,
        analysisJobId: input.metadata?.analysisJobId,
        targetUrl: input.canonicalUrl,
        adapter,
        maxReviews: input.maxReviews,
        allowedFixtureOrigin: this.allowedFixtureOrigin,
        headlessOverride: input.headlessOverride,
        captureScreenshots: input.captureScreenshots,
        onTelemetry: (snap) => this.recordTelemetrySnapshot(snap, persistPreview),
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
        actorId: `hermes-${this.config.browserProvider}-${adapter.adapterVersion}`,
        datasetId,
        status: storedRun.status,
        startedAt,
        estimatedCostUsd: 0,
      };
    } catch (error) {
      storedRun.status = storedRun.cancelled ? 'ABORTED' : 'FAILED';
      storedRun.finishedAt = new Date().toISOString();
      storedRun.errorMessage = error instanceof Error ? error.message : String(error);
      this.logger?.error('Hermes browser scraping run failed', {
        scraping_job_id: runId,
        marketplace: input.marketplace,
        errorMessage: storedRun.errorMessage,
      });
      return {
        runId,
        provider: this.name,
        actorId: `hermes-${this.config.browserProvider}-${adapter.adapterVersion}`,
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
      throw new Error(`Hermes browser run not found: ${runId}`);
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
      throw new Error(`Hermes browser dataset not found: ${datasetId}`);
    }
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    const limit = 100;
    const slice = items.slice(offset, offset + limit);
    const nextCursor = offset + limit < items.length ? String(offset + limit) : null;
    return {
      datasetId,
      items: slice,
      nextCursor,
      totalCount: items.length,
    };
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (run) {
      run.cancelled = true;
      run.status = 'ABORTED';
      run.finishedAt = new Date().toISOString();
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    const h = BrowserHealthManager.check(this.config, this.resourceManager);
    return {
      provider: this.name,
      healthy: h.healthy,
      message: h.message,
      checkedAt: h.checkedAt,
    };
  }
}

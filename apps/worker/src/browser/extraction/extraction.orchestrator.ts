import type { StructuredLogger } from '@producttruth/logger';
import type { WorkerBrowserConfig } from '../config/browser.config.js';
import type { BrowserDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
import { redactSensitiveUrl } from '../diagnostics/diagnostics.redactor.js';
import type { BrowserSessionManager } from '../lifecycle/browser-session.manager.js';
import type { Mem0ScrapingService } from '../memory/mem0.service.js';
import type { UntrustedMemoryContext } from '../memory/mem0.types.js';
import type {
  MarketplaceBrowserAdapter,
  VerifiedExtractedReview,
} from '../marketplaces/adapter.interface.js';
import { logBrowserOperation } from '../observability/browser.logger.js';
import { traceBrowserOperation, type BrowserTraceSpan } from '../observability/browser.tracing.js';
import { BrowserMetricsCollector } from '../observability/browser.metrics.js';
import { NavigationGuard } from '../security/navigation.guard.js';
import { RedirectGuard } from '../security/redirect.guard.js';
import { UrlGuard } from '../security/url.guard.js';
import { BrowserExtractionError } from './extraction.errors.js';
import { ThreeStageExtractionStrategy } from './extraction.strategy.js';
import type { MarketplaceProductData } from './extraction.validator.js';

export interface LiveBrowserTelemetrySnapshot {
  scrapingJobId: string;
  analysisJobId?: string;
  marketplace: 'amazon' | 'flipkart';
  status: 'STARTING' | 'NAVIGATING' | 'EXTRACTING' | 'COMPLETED' | 'BLOCKED' | 'FAILED';
  browserProvider: string;
  headless: boolean;
  aiProvider: string;
  aiModel: string;
  adaptiveAiConfigured: boolean;
  adaptiveAiUsed: boolean;
  tokensUsed: number;
  mem0Enabled: boolean;
  mem0Hits: number;
  strategyUsed: string;
  pageNumber: number;
  pageUrl: string | null;
  pageTitle: string;
  pageType: string;
  reviewsExtracted: number;
  screenshotDataUrl: string | null;
  errorMessage?: string | null;
  updatedAt: string;
}

export interface PageCheckpoint {
  jobId: string;
  marketplace: string;
  pageNumber: number;
  pageUrl: string;
  nextPageUrl: string | null;
  pageFingerprint: string;
  reviewsCollected: number;
  pageStatus: 'COMPLETED' | 'EMPTY' | 'BLOCKED' | 'FAILED';
  lastProcessedAt: string;
}

export interface OrchestratedExtractionResult {
  scrapingJobId: string;
  browserSessionId: string;
  marketplace: 'amazon' | 'flipkart';
  product: MarketplaceProductData;
  reviews: VerifiedExtractedReview[];
  invalidRecords: Array<{ pageNumber: number; index: number; reason: string }>;
  checkpoints: PageCheckpoint[];
  metrics: ReturnType<BrowserMetricsCollector['snapshot']>;
  spans: BrowserTraceSpan[];
  status: 'SUCCEEDED' | 'PARTIAL' | 'BLOCKED';
  blockedReason?: string;
}

function classifyNavigationError(error: unknown): BrowserExtractionError {
  if (error instanceof BrowserExtractionError) return error;
  const msg = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || /timeout|timed out/i.test(msg)) {
    return new BrowserExtractionError('NAVIGATION_TIMEOUT', msg);
  }
  if (/unsafe url|blocked|disallowed|malformed/i.test(msg)) {
    return new BrowserExtractionError('UNSUPPORTED_DOMAIN', msg);
  }
  return new BrowserExtractionError('BROWSER_DISCONNECTED', msg);
}

export class ExtractionOrchestrator {
  constructor(
    private readonly config: WorkerBrowserConfig,
    private readonly sessionManager: BrowserSessionManager,
    private readonly logger?: StructuredLogger,
    private readonly mem0Service?: Mem0ScrapingService,
  ) {}

  async run(params: {
    scrapingJobId: string;
    analysisJobId?: string;
    targetUrl: string;
    adapter: MarketplaceBrowserAdapter;
    maxReviews: number;
    allowedFixtureOrigin?: string;
    headlessOverride?: boolean;
    captureScreenshots?: boolean;
    onTelemetry?: (snapshot: LiveBrowserTelemetrySnapshot) => void;
    isCancelled?: () => boolean;
    onCheckpoint?: (
      checkpoint: PageCheckpoint,
      pageReviews: VerifiedExtractedReview[],
    ) => Promise<void>;
    diagnostics?: BrowserDiagnosticCollector;
  }): Promise<OrchestratedExtractionResult> {
    const metrics = new BrowserMetricsCollector();
    const spans: BrowserTraceSpan[] = [];
    const checkpoints: PageCheckpoint[] = [];
    const collectedReviews: VerifiedExtractedReview[] = [];
    const invalidRecords: Array<{ pageNumber: number; index: number; reason: string }> = [];
    const seenFingerprints = new Set<string>();
    const deadlineMs = Date.now() + this.config.jobTimeoutMs;
    const diag = params.diagnostics;
    const effectiveHeadless = params.headlessOverride ?? this.config.headless;
    const allowFallback = Boolean(this.config.modelName && this.config.modelApiKey);
    let latestScreenshotDataUrl: string | null = null;
    let totalTokensUsed = 0;
    let adaptiveAiUsed = false;
    let latestPageTitle = '';
    let latestPageType = 'UNKNOWN';
    let latestPageUrl = redactSensitiveUrl(params.targetUrl);
    let latestPageNumber = 0;
    let latestStrategy: string = 'approved_dom_selector';
    let latestMem0Hits = 0;

    const emitTelemetry = (
      status: LiveBrowserTelemetrySnapshot['status'],
      errorMessage?: string | null,
    ) => {
      if (!params.onTelemetry) return;
      params.onTelemetry({
        scrapingJobId: params.scrapingJobId,
        analysisJobId: params.analysisJobId,
        marketplace: params.adapter.marketplace,
        status,
        browserProvider: this.config.browserProvider,
        headless: effectiveHeadless,
        aiProvider: this.config.modelProvider || 'tokenrouter',
        aiModel: this.config.modelName || 'not-configured',
        adaptiveAiConfigured: allowFallback,
        adaptiveAiUsed,
        tokensUsed: totalTokensUsed,
        mem0Enabled: Boolean(this.mem0Service),
        mem0Hits: latestMem0Hits,
        strategyUsed: latestStrategy,
        pageNumber: latestPageNumber,
        pageUrl: latestPageUrl,
        pageTitle: latestPageTitle,
        pageType: latestPageType,
        reviewsExtracted: collectedReviews.length,
        screenshotDataUrl: latestScreenshotDataUrl,
        errorMessage: errorMessage ?? null,
        updatedAt: new Date().toISOString(),
      });
    };

    emitTelemetry('STARTING');

    const urlObj = diag
      ? await diag.runStage('url_validation', () =>
          UrlGuard.validateNavigationTarget(params.targetUrl, {
            allowedFixtureOrigin: params.allowedFixtureOrigin,
          }),
        )
      : new URL(params.targetUrl);

    const resolved = diag
      ? await diag.runStage('marketplace_identity_detection', async () => {
          const identity = await params.adapter.resolveProductIdentity(urlObj);
          diag.setIdentity(identity.marketplace, identity.externalProductId);
          return identity;
        })
      : await params.adapter.resolveProductIdentity(urlObj);

    const allowedFixtureHost = params.allowedFixtureOrigin
      ? new URL(params.allowedFixtureOrigin).host
      : undefined;

    const startupStart = Date.now();
    const session = await traceBrowserOperation(
      'browser.startSession',
      () =>
        this.sessionManager.startSession({
          scrapingJobId: params.scrapingJobId,
          allowedFixtureHost,
          headlessOverride: params.headlessOverride,
          diagnostics: diag,
        }),
      spans,
    );
    metrics.record({ browserStartupMs: Date.now() - startupStart });

    const capturePreviewScreenshot = async () => {
      if (!params.captureScreenshots) return;
      try {
        const buf = await session.page.screenshot({ type: 'jpeg', quality: 50 });
        latestScreenshotDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
      } catch {
        // Non-fatal: screenshot capture must never abort scraping
      }
    };

    const sessionId = session.metadata.sessionId;
    let failureReason: string | undefined;

    try {
      this.sessionManager.updateState(sessionId, 'NAVIGATING', diag);
      emitTelemetry('NAVIGATING');
      const navStart = Date.now();
      const initialNav = await traceBrowserOperation(
        'page.goto.product',
        async () => {
          const navExec = async () => {
            try {
              return await NavigationGuard.safeGoto(session.page, params.targetUrl, {
                timeoutMs: this.config.pageTimeoutMs,
                allowedFixtureOrigin: params.allowedFixtureOrigin,
              });
            } catch (err) {
              throw classifyNavigationError(err);
            }
          };
          return diag ? diag.runStage('initial_navigation', navExec) : navExec();
        },
        spans,
      );
      metrics.record({ navigationMs: Date.now() - navStart });

      if (diag) {
        await diag.runStage('final_landed_url', () =>
          RedirectGuard.validateLandedUrl(params.targetUrl, initialNav.landedUrl, {
            allowedFixtureOrigin: params.allowedFixtureOrigin,
          }),
        );
      } else {
        RedirectGuard.validateLandedUrl(params.targetUrl, initialNav.landedUrl, {
          allowedFixtureOrigin: params.allowedFixtureOrigin,
        });
      }

      const initialTitle = diag
        ? await diag.runStage('final_page_title', async () => {
            const title = await session.page.title();
            diag.setLandingMetadata(initialNav.landedUrl, title);
            return title;
          })
        : await session.page.title();

      const initialPageCheck = await params.adapter.detectPageType(
        session.page,
        initialNav.statusCode,
      );
      latestPageUrl = redactSensitiveUrl(initialNav.landedUrl);
      latestPageTitle = initialPageCheck.title ?? initialTitle;
      latestPageType = initialPageCheck.pageType;

      diag?.setPageClassification({
        page_type: initialPageCheck.pageType,
        blocked: initialPageCheck.blocked,
        http_status: initialPageCheck.httpStatus ?? initialNav.statusCode ?? null,
        landed_url_redacted: latestPageUrl,
        page_title: latestPageTitle,
        evidence:
          initialPageCheck.evidence ?? (initialPageCheck.reason ? [initialPageCheck.reason] : []),
      });

      await capturePreviewScreenshot();

      if (initialPageCheck.blocked) {
        const code =
          initialPageCheck.pageType === 'CAPTCHA'
            ? 'CAPTCHA_DETECTED'
            : initialPageCheck.pageType === 'LOGIN_REQUIRED'
              ? 'LOGIN_REQUIRED'
              : initialPageCheck.pageType === 'CONSENT_REQUIRED'
                ? 'CONSENT_REQUIRED'
                : initialPageCheck.pageType === 'RATE_LIMITED'
                  ? 'RATE_LIMITED'
                  : 'ACCESS_DENIED';
        emitTelemetry('BLOCKED', initialPageCheck.reason ?? initialPageCheck.pageType);
        throw new BrowserExtractionError(
          code,
          initialPageCheck.reason ?? `Access blocked: ${initialPageCheck.pageType}`,
        );
      }

      this.sessionManager.updateState(sessionId, 'EXTRACTING', diag);
      emitTelemetry('EXTRACTING');
      const memoryContext: UntrustedMemoryContext | undefined = this.mem0Service
        ? await this.mem0Service
            .retrieveExtractionContext({
              marketplace: params.adapter.marketplace,
              pageType: initialPageCheck.pageType,
            })
            .catch(() => undefined)
        : undefined;
      latestMem0Hits = memoryContext?.selectorHints.length ?? 0;

      const baseContext = {
        page: session.page,
        browserConfig: this.config,
        resolved,
        currentUrl: initialNav.landedUrl,
        pageNumber: 1,
        maxReviewsRemaining: Math.min(params.maxReviews, this.config.maxReviewsPerProduct),
        pageTimeoutMs: this.config.pageTimeoutMs,
        allowAdaptiveFallback: allowFallback,
        allowedFixtureOrigin: params.allowedFixtureOrigin,
        memoryContext,
      };

      const product = await traceBrowserOperation(
        'adapter.extractProduct',
        () =>
          diag
            ? diag.runStage('product_identity_detection', () =>
                params.adapter.extractProduct(baseContext),
              )
            : params.adapter.extractProduct(baseContext),
        spans,
      );

      let nextPageUrl: string | null =
        initialPageCheck.pageType === 'REVIEW_PAGE'
          ? initialNav.landedUrl
          : diag
            ? await diag.runStage('review_section_discovery', () =>
                params.adapter.buildReviewsPageUrl(baseContext),
              )
            : await params.adapter.buildReviewsPageUrl(baseContext);

      if (initialPageCheck.pageType === 'REVIEW_PAGE' && diag) {
        diag.markStage('review_section_discovery', 'PASSED', {
          details: { mode: 'already_on_review_page' },
        });
      }

      if (!nextPageUrl) {
        nextPageUrl = initialNav.landedUrl;
      }

      const maxPages = this.config.maxPagesPerJob;
      const targetReviews = Math.min(params.maxReviews, this.config.maxReviewsPerProduct);
      let navigatedToReviews = false;
      let lastStrategyUsed:
        'approved_dom_selector' | 'memory_assisted_selector' | 'adaptive_ai_extract' =
        'approved_dom_selector';
      const usedMemoryIds = new Set<string>();
      const extractionStartedMs = Date.now();

      for (let pageNumber = 1; pageNumber <= maxPages && nextPageUrl; pageNumber++) {
        if (params.isCancelled?.()) {
          throw new BrowserExtractionError('JOB_CANCELLED', 'Extraction cancelled by user.');
        }
        if (Date.now() > deadlineMs) {
          throw new BrowserExtractionError('JOB_TIMEOUT', 'Browser job deadline exceeded.');
        }
        if (collectedReviews.length >= targetReviews) {
          break;
        }

        const currentLanded = session.page.url();
        if (currentLanded !== nextPageUrl) {
          navigatedToReviews = true;
          this.sessionManager.updateState(sessionId, 'NAVIGATING', diag);
          const pNavStart = Date.now();
          const navigate = async () => {
            try {
              return await NavigationGuard.safeGoto(session.page, nextPageUrl!, {
                timeoutMs: this.config.pageTimeoutMs,
                allowedFixtureOrigin: params.allowedFixtureOrigin,
              });
            } catch (err) {
              throw classifyNavigationError(err);
            }
          };
          const navRes = await (diag
            ? diag.runStage('review_page_navigation', navigate)
            : navigate());
          metrics.record({ navigationMs: Date.now() - pNavStart });

          const check = await params.adapter.detectPageType(session.page, navRes.statusCode);
          diag?.setPageClassification({
            page_type: check.pageType,
            blocked: check.blocked,
            http_status: check.httpStatus ?? navRes.statusCode ?? null,
            landed_url_redacted: redactSensitiveUrl(navRes.landedUrl),
            page_title: check.title ?? initialTitle,
            evidence: check.evidence ?? (check.reason ? [check.reason] : []),
          });
          if (check.blocked) {
            const code =
              check.pageType === 'CAPTCHA'
                ? 'CAPTCHA_DETECTED'
                : check.pageType === 'LOGIN_REQUIRED'
                  ? 'LOGIN_REQUIRED'
                  : check.pageType === 'CONSENT_REQUIRED'
                    ? 'CONSENT_REQUIRED'
                    : check.pageType === 'RATE_LIMITED'
                      ? 'RATE_LIMITED'
                      : 'ACCESS_DENIED';
            throw new BrowserExtractionError(
              code,
              check.reason ?? `Blocked during pagination: ${check.pageType}`,
            );
          }
        } else if (!navigatedToReviews && pageNumber === 1 && diag) {
          diag.markStage('review_page_navigation', 'PASSED', {
            details: { reusedCurrentPage: true },
          });
        }

        this.sessionManager.updateState(sessionId, 'EXTRACTING', diag);
        const pageCtx = {
          ...baseContext,
          currentUrl: session.page.url(),
          pageNumber,
          maxReviewsRemaining: targetReviews - collectedReviews.length,
        };

        const extractedPage = await traceBrowserOperation(
          `strategy.extractPageReviews.${pageNumber}`,
          () => {
            const runExtract = () =>
              ThreeStageExtractionStrategy.extractPageReviews({
                adapter: params.adapter,
                context: pageCtx,
                metrics,
              });
            return diag ? diag.runStage('review_extraction', runExtract) : runExtract();
          },
          spans,
        );

        metrics.record({ pagesProcessed: 1 });
        if (extractedPage.strategyUsed) {
          lastStrategyUsed = extractedPage.strategyUsed;
          latestStrategy = extractedPage.strategyUsed;
        }
        if (extractedPage.strategyUsed === 'adaptive_ai_extract') {
          adaptiveAiUsed = true;
        }
        totalTokensUsed += extractedPage.tokensUsed ?? 0;
        latestPageNumber = pageNumber;
        latestPageUrl = redactSensitiveUrl(extractedPage.pageUrl);
        latestPageType = extractedPage.pageType;
        for (const memId of extractedPage.usedMemoryIds ?? []) {
          usedMemoryIds.add(memId);
        }

        if (seenFingerprints.has(extractedPage.pageFingerprint)) {
          logBrowserOperation(
            this.logger,
            'warn',
            'Repeated page fingerprint detected; stopping pagination',
            {
              scraping_job_id: params.scrapingJobId,
              browser_session_id: sessionId,
              marketplace: params.adapter.marketplace,
              pageNumber,
            },
          );
          break;
        }
        seenFingerprints.add(extractedPage.pageFingerprint);

        const needed = targetReviews - collectedReviews.length;
        const acceptedForPage = extractedPage.reviews.slice(0, needed);
        collectedReviews.push(...acceptedForPage);
        for (const inv of extractedPage.invalidRecords) {
          invalidRecords.push({ pageNumber, ...inv });
        }

        if (pageNumber === 1 || acceptedForPage.length > 0) {
          await capturePreviewScreenshot();
        }
        emitTelemetry('EXTRACTING');

        const candidateNextUrl =
          collectedReviews.length < targetReviews
            ? await params.adapter.findNextPage(pageCtx)
            : null;

        const checkpoint: PageCheckpoint = {
          jobId: params.scrapingJobId,
          marketplace: params.adapter.marketplace,
          pageNumber,
          pageUrl: extractedPage.pageUrl,
          nextPageUrl: candidateNextUrl,
          pageFingerprint: extractedPage.pageFingerprint,
          reviewsCollected: acceptedForPage.length,
          pageStatus: extractedPage.pageType === 'EMPTY_RESULTS' ? 'EMPTY' : 'COMPLETED',
          lastProcessedAt: new Date().toISOString(),
        };
        checkpoints.push(checkpoint);

        if (extractedPage.pageType === 'EMPTY_RESULTS' && diag) {
          diag.setPageClassification({
            page_type: 'EMPTY_RESULTS',
            blocked: false,
            http_status: initialNav.statusCode,
            landed_url_redacted: redactSensitiveUrl(extractedPage.pageUrl),
            page_title: initialTitle,
            evidence: ['empty_reviews_marker_after_navigation'],
          });
        }

        if (params.onCheckpoint) {
          await params.onCheckpoint(checkpoint, acceptedForPage);
        }

        if (extractedPage.pageType === 'EMPTY_RESULTS' || !candidateNextUrl) {
          break;
        }

        nextPageUrl = candidateNextUrl;
      }

      if (diag) {
        const snap = metrics.snapshot();
        diag.setReviewCounts(snap.reviewsExtracted, collectedReviews.length, invalidRecords.length);
        if (invalidRecords.length > 0 && collectedReviews.length === 0) {
          diag.markStage('schema_validation', 'FAILED', {
            errorCode: 'EXTRACTION_VALIDATION_FAILED',
            errorMessage: invalidRecords.map((r) => r.reason).join('; '),
          });
          diag.markStage('evidence_validation', 'SKIPPED');
        } else {
          diag.markStage('schema_validation', 'PASSED', {
            details: { validCount: collectedReviews.length, rejectedCount: invalidRecords.length },
          });
          const missingEvidence = collectedReviews.some((r) => !r.evidence?.evidenceHash);
          if (missingEvidence) {
            diag.markStage('evidence_validation', 'FAILED', {
              errorCode: 'EVIDENCE_MISSING',
              errorMessage: 'One or more extracted reviews lacked evidence hashes.',
            });
          } else {
            diag.markStage('evidence_validation', 'PASSED', {
              details: { verifiedCount: collectedReviews.length },
            });
          }
        }
      }

      if (this.mem0Service) {
        await this.mem0Service
          .recordExtractionOutcome({
            scrapingJobId: params.scrapingJobId,
            marketplace: params.adapter.marketplace,
            pageType: checkpoints.length > 0 ? 'REVIEW_PAGE' : initialPageCheck.pageType,
            strategy: lastStrategyUsed,
            extracted: collectedReviews.length + invalidRecords.length,
            validated: collectedReviews.length,
            rejected: invalidRecords.length,
            selectorFailures: 0,
            extractionDurationMs: Date.now() - extractionStartedMs,
            extractionVersion: params.adapter.adapterVersion,
            verificationStatus: collectedReviews.length > 0 ? 'TESTED' : 'CANDIDATE',
            usedMemoryIds: Array.from(usedMemoryIds),
            evidence: [
              `product:${resolved.externalProductId}`,
              `pages:${checkpoints.length}`,
              `strategy:${lastStrategyUsed}`,
            ],
          })
          .catch(() => undefined);
      }

      emitTelemetry('COMPLETED');
      return {
        scrapingJobId: params.scrapingJobId,
        browserSessionId: sessionId,
        marketplace: params.adapter.marketplace,
        product,
        reviews: collectedReviews,
        invalidRecords,
        checkpoints,
        metrics: metrics.snapshot(),
        spans,
        status: 'SUCCEEDED',
      };
    } catch (error) {
      failureReason = error instanceof Error ? error.message : String(error);
      emitTelemetry(
        error instanceof BrowserExtractionError &&
          [
            'CAPTCHA_DETECTED',
            'ACCESS_DENIED',
            'LOGIN_REQUIRED',
            'CONSENT_REQUIRED',
            'RATE_LIMITED',
          ].includes(error.errorCode)
          ? 'BLOCKED'
          : 'FAILED',
        failureReason,
      );
      if (this.mem0Service && error instanceof BrowserExtractionError) {
        await this.mem0Service
          .recordExtractionOutcome({
            scrapingJobId: params.scrapingJobId,
            marketplace: params.adapter.marketplace,
            pageType: 'UNKNOWN',
            strategy: 'approved_dom_selector',
            extracted: collectedReviews.length,
            validated: collectedReviews.length,
            rejected: invalidRecords.length,
            selectorFailures: 1,
            extractionDurationMs: 0,
            extractionVersion: params.adapter.adapterVersion,
            verificationStatus: 'CANDIDATE',
            usedMemoryIds: [],
            failureCategory: error.errorCode,
            failureReason: error.message,
            evidence: [`product:${resolved.externalProductId}`, `error:${error.errorCode}`],
          })
          .catch(() => undefined);
      }
      if (
        error instanceof BrowserExtractionError &&
        [
          'CAPTCHA_DETECTED',
          'ACCESS_DENIED',
          'LOGIN_REQUIRED',
          'CONSENT_REQUIRED',
          'RATE_LIMITED',
        ].includes(error.errorCode)
      ) {
        diag?.recordPrimaryError(
          checkpoints.length > 0 ? 'review_page_navigation' : 'initial_navigation',
          error,
        );
        return {
          scrapingJobId: params.scrapingJobId,
          browserSessionId: sessionId,
          marketplace: params.adapter.marketplace,
          product: {
            externalProductId: resolved.externalProductId,
            title: `${resolved.marketplace.toUpperCase()} Product ${resolved.externalProductId}`,
          },
          reviews: collectedReviews,
          invalidRecords,
          checkpoints,
          metrics: metrics.snapshot(),
          spans,
          status: 'BLOCKED',
          blockedReason: error.message,
        };
      }
      diag?.recordPrimaryError('unknown', error);
      throw error;
    } finally {
      await this.sessionManager.closeSession(sessionId, failureReason, diag);
    }
  }
}

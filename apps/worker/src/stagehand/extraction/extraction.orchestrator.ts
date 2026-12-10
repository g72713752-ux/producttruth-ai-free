import type { StructuredLogger } from '@producttruth/logger';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';
import type { StagehandDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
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
import { StagehandMetricsCollector } from '../observability/stagehand.metrics.js';
import { NavigationGuard } from '../security/navigation.guard.js';
import { RedirectGuard } from '../security/redirect.guard.js';
import { UrlGuard } from '../security/url.guard.js';
import { StagehandExtractionError } from './extraction.errors.js';
import { ThreeStageExtractionStrategy } from './extraction.strategy.js';
import type { MarketplaceProductData } from './extraction.validator.js';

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
  metrics: ReturnType<StagehandMetricsCollector['snapshot']>;
  spans: BrowserTraceSpan[];
  status: 'SUCCEEDED' | 'PARTIAL' | 'BLOCKED';
  blockedReason?: string;
}

function classifyNavigationError(error: unknown): StagehandExtractionError {
  if (error instanceof StagehandExtractionError) return error;
  const msg = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || /timeout|timed out/i.test(msg)) {
    return new StagehandExtractionError('NAVIGATION_TIMEOUT', msg);
  }
  if (/unsafe url|blocked|disallowed|malformed/i.test(msg)) {
    return new StagehandExtractionError('UNSUPPORTED_DOMAIN', msg);
  }
  return new StagehandExtractionError('BROWSER_DISCONNECTED', msg);
}

export class ExtractionOrchestrator {
  constructor(
    private readonly config: StagehandRuntimeConfig,
    private readonly sessionManager: BrowserSessionManager,
    private readonly logger?: StructuredLogger,
    private readonly mem0Service?: Mem0ScrapingService,
  ) {}

  async run(params: {
    scrapingJobId: string;
    targetUrl: string;
    adapter: MarketplaceBrowserAdapter;
    maxReviews: number;
    allowedFixtureOrigin?: string;
    isCancelled?: () => boolean;
    onCheckpoint?: (
      checkpoint: PageCheckpoint,
      pageReviews: VerifiedExtractedReview[],
    ) => Promise<void>;
    diagnostics?: StagehandDiagnosticCollector;
  }): Promise<OrchestratedExtractionResult> {
    const metrics = new StagehandMetricsCollector();
    const spans: BrowserTraceSpan[] = [];
    const checkpoints: PageCheckpoint[] = [];
    const collectedReviews: VerifiedExtractedReview[] = [];
    const invalidRecords: Array<{ pageNumber: number; index: number; reason: string }> = [];
    const seenFingerprints = new Set<string>();
    const deadlineMs = Date.now() + this.config.jobTimeoutMs;
    const diag = params.diagnostics;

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
          diagnostics: diag,
        }),
      spans,
    );
    metrics.record({ browserStartupMs: Date.now() - startupStart });

    const sessionId = session.metadata.sessionId;
    let failureReason: string | undefined;

    try {
      this.sessionManager.updateState(sessionId, 'NAVIGATING', diag);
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

      diag?.setPageClassification({
        page_type: initialPageCheck.pageType,
        blocked: initialPageCheck.blocked,
        http_status: initialPageCheck.httpStatus ?? initialNav.statusCode ?? null,
        landed_url_redacted: redactSensitiveUrl(initialNav.landedUrl),
        page_title: initialPageCheck.title ?? initialTitle,
        evidence:
          initialPageCheck.evidence ?? (initialPageCheck.reason ? [initialPageCheck.reason] : []),
      });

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
        throw new StagehandExtractionError(
          code,
          initialPageCheck.reason ?? `Access blocked: ${initialPageCheck.pageType}`,
        );
      }

      this.sessionManager.updateState(sessionId, 'EXTRACTING', diag);
      const allowFallback = Boolean(this.config.modelName && this.config.modelApiKey);
      const memoryContext: UntrustedMemoryContext | undefined = this.mem0Service
        ? await this.mem0Service
            .retrieveExtractionContext({
              marketplace: params.adapter.marketplace,
              pageType: initialPageCheck.pageType,
            })
            .catch(() => undefined)
        : undefined;

      const baseContext = {
        page: session.page,
        stagehand: session.stagehand,
        resolved,
        currentUrl: initialNav.landedUrl,
        pageNumber: 1,
        maxReviewsRemaining: Math.min(params.maxReviews, this.config.maxReviewsPerProduct),
        pageTimeoutMs: this.config.pageTimeoutMs,
        allowStagehandFallback: allowFallback,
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
        'approved_dom_selector' | 'memory_assisted_selector' | 'stagehand_observe_extract' =
        'approved_dom_selector';
      const usedMemoryIds = new Set<string>();
      const extractionStartedMs = Date.now();

      for (let pageNumber = 1; pageNumber <= maxPages && nextPageUrl; pageNumber++) {
        if (params.isCancelled?.()) {
          throw new StagehandExtractionError('JOB_CANCELLED', 'Extraction cancelled by user.');
        }
        if (Date.now() > deadlineMs) {
          throw new StagehandExtractionError('JOB_TIMEOUT', 'Stagehand job deadline exceeded.');
        }
        if (collectedReviews.length >= targetReviews) {
          break;
        }

        const currentLanded = await session.page.url();
        if (currentLanded !== nextPageUrl) {
          navigatedToReviews = true;
          this.sessionManager.updateState(sessionId, 'NAVIGATING', diag);
          const pNavStart = Date.now();
          const navRes = await (diag
            ? diag.runStage('review_page_navigation', async () => {
                try {
                  return await NavigationGuard.safeGoto(session.page, nextPageUrl!, {
                    timeoutMs: this.config.pageTimeoutMs,
                    allowedFixtureOrigin: params.allowedFixtureOrigin,
                  });
                } catch (err) {
                  throw classifyNavigationError(err);
                }
              })
            : NavigationGuard.safeGoto(session.page, nextPageUrl, {
                timeoutMs: this.config.pageTimeoutMs,
                allowedFixtureOrigin: params.allowedFixtureOrigin,
              }));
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
            throw new StagehandExtractionError(
              check.pageType === 'CAPTCHA' ? 'CAPTCHA_DETECTED' : 'ACCESS_DENIED',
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
          currentUrl: await session.page.url(),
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
        }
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
      if (this.mem0Service && error instanceof StagehandExtractionError) {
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
        error instanceof StagehandExtractionError &&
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

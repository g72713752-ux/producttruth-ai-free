import { resolve } from 'node:path';
import type { AppConfig } from '@producttruth/config';
import { MarketplaceResolver } from '@producttruth/scraping-contracts';
import { createStagehandModule } from '../stagehand.module.js';
import { StagehandDiagnosticCollector } from './diagnostics.collector.js';
import { writeDiagnosticsArtifacts } from './diagnostics.reporter.js';
import {
  type DiagnosticOverallStatus,
  type DiagnosticVerificationClaim,
  type MarketplaceDiagnosticResult,
  type RunDiagnosticsInput,
  type StagehandDiagnosticsReport,
} from './diagnostics.types.js';

function combineStatuses(results: MarketplaceDiagnosticResult[]): {
  overall_status: DiagnosticOverallStatus;
  verification_claim: DiagnosticVerificationClaim;
} {
  const executed = results.filter((r) => r.requested);
  if (executed.length === 0) {
    return { overall_status: 'NOT_RUN', verification_claim: 'UNVERIFIED' };
  }
  if (executed.every((r) => r.status === 'PASSED')) {
    const mode = executed[0]?.execution_mode ?? 'fixture';
    return {
      overall_status: 'PASSED',
      verification_claim: mode === 'fixture' ? 'FIXTURE_VERIFIED' : 'LIVE_VERIFIED',
    };
  }
  if (executed.some((r) => r.status === 'FAILED')) {
    return {
      overall_status: executed.some((r) => r.status === 'PASSED') ? 'PARTIAL' : 'FAILED',
      verification_claim: 'FAILED',
    };
  }
  if (executed.some((r) => r.status === 'BLOCKED')) {
    return {
      overall_status: executed.some((r) => r.status === 'PASSED') ? 'PARTIAL' : 'BLOCKED',
      verification_claim: 'BLOCKED',
    };
  }
  if (executed.some((r) => r.status === 'PARTIAL')) {
    return { overall_status: 'PARTIAL', verification_claim: 'PARTIAL' };
  }
  return { overall_status: 'UNVERIFIED', verification_claim: 'UNVERIFIED' };
}

async function runSingleMarketplaceDiagnostic(params: {
  marketplace: 'amazon' | 'flipkart';
  requested: boolean;
  rawUrl?: string;
  appConfig: AppConfig;
  input: RunDiagnosticsInput;
}): Promise<MarketplaceDiagnosticResult> {
  const { marketplace, requested, rawUrl, appConfig, input } = params;
  const browserProvider = appConfig.STAGEHAND_BROWSER_PROVIDER;
  const collector = new StagehandDiagnosticCollector(
    marketplace,
    input.mode,
    browserProvider,
    requested,
    rawUrl,
    input.retryCount ?? 0,
  );
  const persistenceUsed = Boolean(input.persistenceHook);

  if (!requested) {
    return collector.buildResult(false);
  }

  // Enforce explicit URL requirement for live execution without silently falling back to fixtures
  if (!rawUrl || !rawUrl.trim()) {
    const err = new Error(
      `Missing ${marketplace.toUpperCase()} test URL while run_${marketplace}=true.`,
    );
    collector.markStage('url_validation', 'FAILED', {
      errorCode: 'MISSING_URL',
      errorMessage: err.message,
    });
    collector.recordPrimaryError('url_validation', err);
    return collector.buildResult(persistenceUsed);
  }

  const stagehandConfigOverrides: AppConfig = {
    ...appConfig,
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: true,
    STAGEHAND_MAX_REVIEWS_PER_PRODUCT: Math.max(input.reviewLimit, 1),
  };

  let resolvedProduct: ReturnType<typeof MarketplaceResolver.resolve> | null = null;
  if (input.mode === 'live') {
    try {
      resolvedProduct = await collector.runStage(
        'url_validation',
        () => {
          const r = MarketplaceResolver.resolve(rawUrl);
          if (r.marketplace !== marketplace) {
            throw new Error(`URL resolved to "${r.marketplace}", expected "${marketplace}".`);
          }
          return r;
        },
        { errorCode: 'INVALID_URL' },
      );
    } catch {
      return collector.buildResult(persistenceUsed);
    }
  } else {
    // Fixture mode validates URL syntax and origin against controlled fixture server
    const fixtureExternalId = marketplace === 'amazon' ? 'B09XS7JWHH' : 'MOBGTAGPTB3VS24W';
    resolvedProduct = {
      marketplace,
      countryCode: 'IN',
      currency: 'INR',
      externalProductId: fixtureExternalId,
      canonicalUrl: rawUrl,
      originalUrl: rawUrl,
      variantHints: {},
    };
  }

  const mod = createStagehandModule(stagehandConfigOverrides, {
    allowedFixtureOrigin: input.mode === 'fixture' ? input.allowedFixtureOrigin : undefined,
  });

  try {
    const run = await mod.provider.start({
      marketplace: resolvedProduct.marketplace,
      countryCode: resolvedProduct.countryCode,
      productExternalId: resolvedProduct.externalProductId,
      canonicalUrl: resolvedProduct.canonicalUrl,
      maxReviews: input.reviewLimit,
      idempotencyKey: `diag-${marketplace}-${Date.now()}`,
      diagnostics: collector,
    });

    const details = mod.provider.getRunDetails(run.runId);
    const runStatus = await mod.provider.getRunStatus(run.runId);

    if (run.status === 'FAILED' && details?.status !== 'BLOCKED') {
      const err = new Error(runStatus.errorMessage ?? 'Stagehand diagnostic run failed');
      collector.recordPrimaryError('unknown', err);
    }

    if (input.persistenceHook) {
      if (details && details.status === 'SUCCEEDED') {
        await collector.runStage('database_persistence', async () => {
          const persisted = await input.persistenceHook!({
            marketplace,
            externalProductId: resolvedProduct!.externalProductId,
            validatedReviewCount: details.reviews.length,
            executionMode: input.mode,
          });
          collector.setPersistenceVerified(true);
          return persisted;
        });
      } else {
        collector.markStage('database_persistence', 'SKIPPED', {
          details: { reason: 'Skipped persistence because extraction did not succeed' },
        });
      }
    } else {
      collector.markStage('database_persistence', 'SKIPPED', {
        details: { reason: 'No persistence hook configured for diagnostic run' },
      });
    }
  } catch (error) {
    collector.recordPrimaryError('unknown', error);
  } finally {
    await mod.sessionManager.closeAllSessions('Diagnostics completed').catch(() => {});
  }

  return collector.buildResult(persistenceUsed);
}

export async function runStagehandDiagnostics(
  appConfig: AppConfig,
  input: RunDiagnosticsInput,
): Promise<{
  report: StagehandDiagnosticsReport;
  artifacts?: { jsonPath: string; markdownPath: string };
}> {
  const amazonResult = await runSingleMarketplaceDiagnostic({
    marketplace: 'amazon',
    requested: input.runAmazon,
    rawUrl: input.amazonTestUrl,
    appConfig,
    input,
  });

  const flipkartResult = await runSingleMarketplaceDiagnostic({
    marketplace: 'flipkart',
    requested: input.runFlipkart,
    rawUrl: input.flipkartTestUrl,
    appConfig,
    input,
  });

  const combined = combineStatuses([amazonResult, flipkartResult]);

  const report: StagehandDiagnosticsReport = {
    report_version: '2.0.0',
    execution_mode: input.mode,
    browser_provider: appConfig.STAGEHAND_BROWSER_PROVIDER,
    review_limit: input.reviewLimit,
    overall_status: combined.overall_status,
    verification_claim: combined.verification_claim,
    generated_at: new Date().toISOString(),
    amazon: amazonResult,
    flipkart: flipkartResult,
  };

  let artifacts: { jsonPath: string; markdownPath: string } | undefined;
  if (input.artifactsDir) {
    artifacts = writeDiagnosticsArtifacts(report, resolve(input.artifactsDir));
  }

  return { report, artifacts };
}

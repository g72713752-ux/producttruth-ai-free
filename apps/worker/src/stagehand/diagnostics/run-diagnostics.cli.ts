import { resolve } from 'node:path';
import { loadConfig } from '@producttruth/config';
import { startFixtureHtmlServer } from '../providers/fixture-browser.provider.js';
import { runStagehandDiagnostics } from './diagnostics.runner.js';

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === '') return fallback;
  return val.toLowerCase() === 'true' || val === '1';
}

async function main() {
  const appConfig = loadConfig();
  const mode = process.env.DIAGNOSTIC_MODE === 'fixture' ? 'fixture' : 'live';
  const runAmazon = parseBool(process.env.RUN_AMAZON, true);
  const runFlipkart = parseBool(process.env.RUN_FLIPKART, true);
  const reviewLimit = Math.min(
    Math.max(Number.parseInt(process.env.REVIEW_LIMIT ?? '5', 10) || 5, 1),
    20,
  );
  const artifactsDir =
    process.env.DIAGNOSTICS_ARTIFACTS_DIR ??
    resolve(process.cwd(), 'artifacts/stagehand-live-diagnostics');

  let fixtureHandle: Awaited<ReturnType<typeof startFixtureHtmlServer>> | null = null;
  let amazonUrl = process.env.AMAZON_TEST_URL ?? appConfig.STAGEHAND_TEST_AMAZON_URL;
  let flipkartUrl = process.env.FLIPKART_TEST_URL ?? appConfig.STAGEHAND_TEST_FLIPKART_URL;

  try {
    if (mode === 'fixture') {
      fixtureHandle = await startFixtureHtmlServer();
      amazonUrl = `${fixtureHandle.origin}/amazon/dp/B09XS7JWHH`;
      flipkartUrl = `${fixtureHandle.origin}/flipkart/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W`;
    }

    const { report, artifacts } = await runStagehandDiagnostics(appConfig, {
      mode,
      runAmazon,
      runFlipkart,
      amazonTestUrl: amazonUrl,
      flipkartTestUrl: flipkartUrl,
      reviewLimit,
      artifactsDir,
      allowedFixtureOrigin: fixtureHandle?.origin,
    });

    process.stdout.write(
      JSON.stringify(
        {
          overall_status: report.overall_status,
          verification_claim: report.verification_claim,
          amazon: {
            status: report.amazon.status,
            page_type: report.amazon.page_classification?.page_type ?? null,
            failure_stage: report.amazon.error?.failure_stage ?? null,
            error_message: report.amazon.error?.error_message ?? null,
            active_sessions_after_cleanup: report.amazon.cleanup.active_sessions_after_cleanup,
          },
          flipkart: {
            status: report.flipkart.status,
            page_type: report.flipkart.page_classification?.page_type ?? null,
            failure_stage: report.flipkart.error?.failure_stage ?? null,
            error_message: report.flipkart.error?.error_message ?? null,
            active_sessions_after_cleanup: report.flipkart.cleanup.active_sessions_after_cleanup,
          },
          artifacts,
        },
        null,
        2,
      ) + '\n',
    );

    if (
      process.env.DIAGNOSTICS_STRICT_EXIT === 'true' &&
      (report.overall_status === 'FAILED' || report.overall_status === 'BLOCKED')
    ) {
      process.exitCode = 1;
    }
  } finally {
    await fixtureHandle?.close();
  }
}

void main();

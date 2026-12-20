import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '@producttruth/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BrowserCleanupManager,
  BrowserSessionManager,
  runBrowserDiagnostics,
  startFixtureHtmlServer,
  type FixtureServerHandle,
} from '../index.js';

function createTestConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'browser',
    BROWSER_ENABLED: 'true',
    BROWSER_PROVIDER: 'local',
    BROWSER_HEADLESS: 'true',
    BROWSER_MAX_CONCURRENCY: '2',
    BROWSER_START_TIMEOUT_MS: '30000',
    BROWSER_PAGE_TIMEOUT_MS: '15000',
    BROWSER_JOB_TIMEOUT_MS: '45000',
    ...overrides,
  });
}

describe('Hermes Browser Live Diagnostics V2 — Chromium & Failure-Injection Integration', () => {
  let fixtureServer: FixtureServerHandle;
  let edgeCaseServer: http.Server;
  let edgeOrigin = '';
  let tempDir: string;

  beforeAll(async () => {
    fixtureServer = await startFixtureHtmlServer();
    tempDir = mkdtempSync(join(tmpdir(), 'pt-diag-int-'));

    edgeCaseServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', edgeOrigin || 'http://127.0.0.1');
      if (url.pathname.includes('/redirect-evil')) {
        res.writeHead(302, { Location: 'https://evil.example.com/phishing' });
        res.end();
        return;
      }
      if (url.pathname.includes('/slow-hang')) {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><body>Too slow</body></html>');
          }
        }, 4000);
        return;
      }
      if (url.pathname.includes('/http-403')) {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end(
          '<html><head><title>Access Denied</title></head><body>You are blocked.</body></html>',
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<html><title>Not found</title></html>');
    });

    await new Promise<void>((r) => edgeCaseServer.listen(0, '127.0.0.1', r));
    edgeOrigin = `http://127.0.0.1:${(edgeCaseServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await fixtureServer?.close();
    edgeCaseServer?.closeAllConnections?.();
    await new Promise<void>((r) => edgeCaseServer.close(() => r()));
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it(
    'supports independent Amazon-only and Flipkart-only execution without claiming LIVE_VERIFIED on fixtures',
    { timeout: 90000 },
    async () => {
      const amzOnly = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: false,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
        artifactsDir: join(tempDir, 'amz-only'),
      });

      expect(amzOnly.report.amazon.status).toBe('PASSED');
      expect(amzOnly.report.amazon.verification_claim).toBe('FIXTURE_VERIFIED');
      expect(amzOnly.report.amazon.reviews_validated_count).toBe(3);
      expect(amzOnly.report.amazon.cleanup.supervisor_stopped).toBe(true);
      expect(amzOnly.report.amazon.cleanup.browser_closed).toBe(true);
      expect(amzOnly.report.amazon.cleanup.active_sessions_after_cleanup).toBe(0);
      expect(amzOnly.report.flipkart.status).toBe('NOT_RUN');
      expect(existsSync(amzOnly.artifacts!.jsonPath)).toBe(true);
      expect(existsSync(amzOnly.artifacts!.markdownPath)).toBe(true);

      const fkOnly = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: false,
        runFlipkart: true,
        flipkartTestUrl: `${fixtureServer.origin}/flipkart/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
      });

      expect(fkOnly.report.amazon.status).toBe('NOT_RUN');
      expect(fkOnly.report.flipkart.status).toBe('PASSED');
      expect(fkOnly.report.flipkart.verification_claim).toBe('FIXTURE_VERIFIED');
      expect(fkOnly.report.flipkart.cleanup.active_sessions_after_cleanup).toBe(0);
    },
  );

  it(
    'executes both marketplaces independently and isolates persistence checks cleanly',
    { timeout: 90000 },
    async () => {
      let persistedRecords = 0;
      const both = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: true,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
        flipkartTestUrl: `${fixtureServer.origin}/flipkart/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
        artifactsDir: join(tempDir, 'both-pass'),
        persistenceHook: async ({ validatedReviewCount }) => {
          persistedRecords += validatedReviewCount;
          return { persistedCount: validatedReviewCount, diagnosticRunId: 'diag-iso-1' };
        },
      });

      expect(both.report.overall_status).toBe('PASSED');
      expect(both.report.verification_claim).toBe('FIXTURE_VERIFIED');
      expect(both.report.amazon.persistence_verified).toBe(true);
      expect(both.report.flipkart.persistence_verified).toBe(true);
      expect(persistedRecords).toBe(6);

      const md = readFileSync(both.artifacts!.markdownPath, 'utf8');
      expect(md).toContain('Stage Breakdown');
    },
  );

  it(
    'detects CAPTCHA, HTTP 403 ACCESS_DENIED, EMPTY_RESULTS, and unsupported redirects accurately',
    { timeout: 120000 },
    async () => {
      const captchaAndEmpty = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: true,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/blocked-captcha`,
        flipkartTestUrl: `${fixtureServer.origin}/flipkart/sample-phone/p/itm6ac6485515ae4/empty?pid=MOBGTAGPTB3VS24W`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
      });

      expect(captchaAndEmpty.report.amazon.status).toBe('BLOCKED');
      expect(captchaAndEmpty.report.amazon.page_classification?.page_type).toBe('CAPTCHA');
      expect(captchaAndEmpty.report.amazon.cleanup.active_sessions_after_cleanup).toBe(0);

      expect(captchaAndEmpty.report.flipkart.status).toBe('PARTIAL');
      expect(captchaAndEmpty.report.flipkart.page_classification?.page_type).toBe('EMPTY_RESULTS');
      expect(captchaAndEmpty.report.flipkart.reviews_validated_count).toBe(0);

      const deniedAndRedirect = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: true,
        amazonTestUrl: `${edgeOrigin}/amazon/dp/B09XS7JWHH/http-403`,
        flipkartTestUrl: `${edgeOrigin}/flipkart/item/p/123/redirect-evil?pid=MOBGTAGPTB3VS24W`,
        reviewLimit: 3,
        allowedFixtureOrigin: edgeOrigin,
      });

      expect(deniedAndRedirect.report.amazon.status).toBe('BLOCKED');
      expect(deniedAndRedirect.report.amazon.page_classification?.page_type).toBe('ACCESS_DENIED');

      expect(deniedAndRedirect.report.flipkart.status).toBe('FAILED');
      expect(deniedAndRedirect.report.flipkart.page_classification?.page_type).not.toBe('CAPTCHA');
      expect(deniedAndRedirect.report.flipkart.cleanup.active_sessions_after_cleanup).toBe(0);
    },
  );

  it(
    'classifies navigation timeout as NAVIGATION_TIMEOUT (never ACCESS_DENIED) and invalid extraction accurately',
    { timeout: 90000 },
    async () => {
      const timeoutRun = await runBrowserDiagnostics(
        createTestConfig({ BROWSER_PAGE_TIMEOUT_MS: '600' }),
        {
          mode: 'fixture',
          runAmazon: true,
          runFlipkart: false,
          amazonTestUrl: `${edgeOrigin}/amazon/dp/B09XS7JWHH/slow-hang`,
          reviewLimit: 3,
          allowedFixtureOrigin: edgeOrigin,
        },
      );

      expect(timeoutRun.report.amazon.status).toBe('FAILED');
      expect(
        timeoutRun.report.amazon.stages.find((s) => s.stage === 'initial_navigation')?.error_code,
      ).toBe('NAVIGATION_TIMEOUT');
      expect(timeoutRun.report.amazon.page_classification?.page_type).not.toBe('ACCESS_DENIED');
      expect(timeoutRun.report.amazon.cleanup.browser_closed).toBe(true);
    },
  );

  it(
    'handles browser startup failure, Hermes init failure, DB persistence failure, and cleanup failure while preserving original error',
    { timeout: 120000 },
    async () => {
      // 1. Browser startup failure
      const startupFail = await runBrowserDiagnostics(
        createTestConfig({ BROWSER_EXECUTABLE_PATH: 'C:\\missing\\chrome-binary.exe' }),
        {
          mode: 'fixture',
          runAmazon: true,
          runFlipkart: false,
          amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
          reviewLimit: 3,
          allowedFixtureOrigin: fixtureServer.origin,
        },
      );
      expect(startupFail.report.amazon.status).toBe('FAILED');
      expect(startupFail.report.amazon.error?.failure_stage).toBe('chromium_launch');
      expect(startupFail.report.amazon.cleanup.active_sessions_after_cleanup).toBe(0);

      // 2. Hermes browser init failure during session start
      const hbSpy = vi
        .spyOn(BrowserSessionManager.prototype, 'startSession')
        .mockImplementationOnce(async ({ diagnostics }) => {
          diagnostics?.markStage('hermes_browser_initialization', 'FAILED', {
            errorCode: 'HERMES_INIT_ERROR',
            errorMessage: 'Simulated Hermes CDP handshake failure',
          });
          diagnostics?.recordPrimaryError(
            'hermes_browser_initialization',
            new Error('Simulated Hermes CDP handshake failure'),
          );
          throw new Error('Simulated Hermes CDP handshake failure');
        });
      const hbFail = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: false,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
      });
      hbSpy.mockRestore();
      expect(hbFail.report.amazon.status).toBe('FAILED');
      expect(hbFail.report.amazon.error?.failure_stage).toBe('hermes_browser_initialization');
      expect(hbFail.report.amazon.cleanup.active_sessions_after_cleanup).toBe(0);

      // 3. Database persistence failure
      const dbFail = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: false,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
        persistenceHook: async () => {
          throw new Error('Isolated diagnostic DB write failed');
        },
      });
      expect(dbFail.report.amazon.status).toBe('FAILED');
      expect(dbFail.report.amazon.error?.failure_stage).toBe('database_persistence');
      expect(dbFail.report.amazon.error?.error_message).toContain(
        'Isolated diagnostic DB write failed',
      );

      // 4. Invalid extraction + browser cleanup failure -> original extraction error MUST be preserved
      const cleanupSpy = vi
        .spyOn(BrowserCleanupManager, 'closeSessionResources')
        .mockResolvedValueOnce({
          supervisorStopAttempted: true,
          supervisorStopped: false,
          browserCloseAttempted: true,
          browserClosed: false,
          errors: ['browserManager.closeSession(): Simulated cleanup EPIPE'],
        });
      const extractAndCleanupFail = await runBrowserDiagnostics(createTestConfig(), {
        mode: 'fixture',
        runAmazon: true,
        runFlipkart: false,
        amazonTestUrl: `${fixtureServer.origin}/amazon/dp/B09XS7JWHH/changed-selectors`,
        reviewLimit: 3,
        allowedFixtureOrigin: fixtureServer.origin,
      });
      cleanupSpy.mockRestore();
      expect(extractAndCleanupFail.report.amazon.status).toBe('FAILED');
      expect(extractAndCleanupFail.report.amazon.error?.failure_stage).toBe('review_extraction');
      expect(extractAndCleanupFail.report.amazon.error?.error_message).toContain(
        'DOM extraction found 0 review cards',
      );
      expect(extractAndCleanupFail.report.amazon.cleanup.cleanup_errors).toContain(
        'browserManager.closeSession(): Simulated cleanup EPIPE',
      );
    },
  );
});

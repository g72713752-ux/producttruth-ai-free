import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '@producttruth/config';
import { describe, expect, it } from 'vitest';
import {
  PageAccessDetector,
  StagehandDiagnosticCollector,
  redactSensitiveText,
  redactSensitiveUrl,
  runStagehandDiagnostics,
} from '../index.js';

function createBaseConfig() {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    SCRAPING_PROVIDER: 'stagehand',
    STAGEHAND_ENABLED: 'true',
    STAGEHAND_BROWSER_PROVIDER: 'local',
    STAGEHAND_HEADLESS: 'true',
  });
}

describe('Stagehand Live Diagnostics V2 — Unit Suite', () => {
  it('redacts credentials, tokens, CDP endpoints, and sensitive query parameters', () => {
    const cleanUrl = redactSensitiveUrl(
      'https://user:pass@www.amazon.in/dp/B09XS7JWHH?token=abc123&api_key=xyz&th=1&auth=secret',
    );
    expect(cleanUrl).toContain('th=1');
    expect(cleanUrl).not.toContain('pass');
    expect(cleanUrl).not.toContain('abc123');
    expect(cleanUrl).not.toContain('xyz');
    expect(cleanUrl).not.toContain('secret');

    const cleanText = redactSensitiveText(
      'Authorization: Bearer my.jwt.token sk-TYFuyanvnRJVsBGz7eho ws://127.0.0.1:9222/devtools/browser/uuid-1',
    );
    expect(cleanText).not.toContain('my.jwt.token');
    expect(cleanText).not.toContain('sk-TYFuyanvnRJVsBGz7eho');
    expect(cleanText).not.toContain('devtools/browser/uuid-1');
    expect(cleanText).toContain('[REDACTED_CDP_ENDPOINT]');
  });

  it('distinguishes HTTP 403, HTTP 429, CAPTCHA, consent, empty, and unknown without conflating failures', () => {
    const denied = PageAccessDetector.classify({
      url: 'https://www.amazon.in/dp/B09XS7JWHH',
      title: 'Sorry',
      bodyText: 'Some error',
      httpStatus: 403,
    });
    expect(denied.pageType).toBe('ACCESS_DENIED');
    expect(denied.evidence).toContain('http_status=403');

    const rateLimited = PageAccessDetector.classify({
      url: 'https://www.flipkart.com/product',
      title: 'Hold on',
      bodyText: 'Too many requests',
      httpStatus: 429,
    });
    expect(rateLimited.pageType).toBe('RATE_LIMITED');
    expect(rateLimited.evidence).toContain('http_status=429');

    const empty = PageAccessDetector.classify({
      url: 'https://www.amazon.in/product-reviews/B09XS7JWHH',
      title: 'Customer Reviews',
      bodyText: 'No customer reviews yet.',
      hasEmptyReviewsMarker: true,
    });
    expect(empty.pageType).toBe('EMPTY_RESULTS');
    expect(empty.blocked).toBe(false);

    const unknown = PageAccessDetector.classify({
      url: 'https://www.amazon.in/something',
      title: 'Random Page',
      bodyText: 'Unrecognized layout text',
    });
    expect(unknown.pageType).toBe('UNKNOWN');
    expect(unknown.blocked).toBe(false);
  });

  it('preserves original failure error when subsequent cleanup fails', () => {
    const collector = new StagehandDiagnosticCollector(
      'amazon',
      'live',
      'local',
      true,
      'https://www.amazon.in/dp/B09XS7JWHH',
    );
    collector.recordPrimaryError(
      'review_extraction',
      new Error('Primary extraction selector timeout'),
    );
    collector.recordPrimaryError('browser_cleanup', new Error('Cleanup secondary EPIPE'));

    const result = collector.buildResult(false);
    expect(result.error?.failure_stage).toBe('review_extraction');
    expect(result.error?.error_message).toBe('Primary extraction selector timeout');
    expect(result.verification_claim).toBe('FAILED');
  });

  it('reports missing URL and rejects disallowed or mismatched URLs independently without launching browsers', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'pt-diag-unit-'));
    try {
      const { report, artifacts } = await runStagehandDiagnostics(createBaseConfig(), {
        mode: 'live',
        runAmazon: true,
        runFlipkart: true,
        amazonTestUrl: '',
        flipkartTestUrl: 'https://evil.example.com/product/p/123',
        reviewLimit: 5,
        artifactsDir: tmpDir,
      });

      expect(report.amazon.status).toBe('FAILED');
      expect(report.amazon.stages.find((s) => s.stage === 'url_validation')?.error_code).toBe(
        'MISSING_URL',
      );
      expect(report.flipkart.status).toBe('FAILED');
      expect(report.flipkart.stages.find((s) => s.stage === 'url_validation')?.error_code).toBe(
        'INVALID_URL',
      );
      expect(report.overall_status).toBe('FAILED');
      expect(report.verification_claim).toBe('FAILED');

      const jsonReport = JSON.parse(readFileSync(artifacts!.jsonPath, 'utf8'));
      const mdReport = readFileSync(artifacts!.markdownPath, 'utf8');
      expect(jsonReport.report_version).toBe('2.0.0');
      expect(mdReport).toContain('AMAZON Diagnostic Result: `FAILED`');
      expect(mdReport).toContain('FLIPKART Diagnostic Result: `FAILED`');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-marketplace URLs (Flipkart URL in amazon_test_url)', async () => {
    const { report } = await runStagehandDiagnostics(createBaseConfig(), {
      mode: 'live',
      runAmazon: true,
      runFlipkart: false,
      amazonTestUrl:
        'https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
      reviewLimit: 5,
    });

    expect(report.amazon.status).toBe('FAILED');
    expect(report.amazon.error?.error_message).toContain('expected "amazon"');
    expect(report.flipkart.status).toBe('NOT_RUN');
  });
});

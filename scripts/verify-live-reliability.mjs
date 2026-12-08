import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/dist/index.js';
import { MarketplaceResolver } from '../packages/scraping-contracts/dist/index.js';
import {
  BrowserResourceManager,
  BrowserSessionManager,
  ExtractionFactory,
  PageAccessDetector,
  ThreeStageExtractionStrategy,
  StagehandMetricsCollector,
} from '../apps/worker/dist/stagehand/index.js';

const AMAZON_PRODUCTS = [
  {
    bucket: 'high-volume',
    expectedReviews: '83.5K (3.8*)',
    url: 'https://www.amazon.in/dp/B07L8KNP5F',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '33.2K (4.2*)',
    url: 'https://www.amazon.in/dp/B0BS1RT9S2',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '29.6K (4.2*)',
    url: 'https://www.amazon.in/dp/B0FC2Y8XYF',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '17.7K (4.2*)',
    url: 'https://www.amazon.in/dp/B0BXXPG6FP',
  },
  {
    bucket: 'medium-volume',
    expectedReviews: '872 (4.0*)',
    url: 'https://www.amazon.in/dp/B0HK7XKRZ9',
  },
  {
    bucket: 'low-rating-mixed',
    expectedReviews: '46 (3.1*)',
    url: 'https://www.amazon.in/dp/B0H29V5PRZ',
  },
  {
    bucket: 'few-reviews',
    expectedReviews: '16 (3.7*)',
    url: 'https://www.amazon.in/dp/B0FJ9Z4F2M',
  },
  {
    bucket: 'ratings-only-zero-reviews',
    expectedReviews: '5 ratings / 0 reviews (4.5*)',
    url: 'https://www.amazon.in/dp/B07DDBMVZT',
  },
  {
    bucket: 'single-review',
    expectedReviews: '1 (5.0*)',
    url: 'https://www.amazon.in/dp/B0HSP1C2R3',
  },
  {
    bucket: 'zero-reviews',
    expectedReviews: '0 (none)',
    url: 'https://www.amazon.in/dp/B0HNN14N6R',
  },
];

const FLIPKART_PRODUCTS = [
  {
    bucket: 'high-volume',
    expectedReviews: '517K (4.1*)',
    url: 'https://www.flipkart.com/goboult-z40-enc-mic-60hr-battery-metal-finish-low-latency-5-3v-bluetooth/p/itm21d4f04d5f53e?pid=ACCGKXHYZECYJRTS',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '406K (4.0*)',
    url: 'https://www.flipkart.com/aroma-nb119-titanium-pro-upto-100-hr-playtime-enc-fast-charging-dual-pairing-neckband-bluetooth/p/itm1203c04be60c1?pid=ACCH8TRJCHFUFDQ3',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '250K (4.6*)',
    url: 'https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
  },
  {
    bucket: 'high-volume',
    expectedReviews: '73.6K (4.2*)',
    url: 'https://www.flipkart.com/goboult-mustang-torq-60hrs-app-support-4mic-enc-breathable-led-5-4v-bluetooth/p/itm74a6b52a73f95?pid=ACCH7KPDFXMWQ6XN',
  },
  {
    bucket: 'low-rating-mixed',
    expectedReviews: '7.3K (3.4*)',
    url: 'https://www.flipkart.com/bullstorm-ultrapod-pink-bluetooth/p/itmec157fda4c362?pid=ACCHBT9NNGFNAPZM',
  },
  {
    bucket: 'low-rating-mixed',
    expectedReviews: '1.2K (3.4*)',
    url: 'https://www.flipkart.com/allons-tws-bluetooth-earbuds-true-wireless-headphone-magsafe-charging-case-a6/p/itma87c934a5fce3?pid=ACCHFYEJEAHHZW9G',
  },
  {
    bucket: 'few-reviews',
    expectedReviews: '660 (3.5*)',
    url: 'https://www.flipkart.com/bullstorm-exclusive-tws-t2-wireless-earbuds-1500mah-powerbank-asap-charge-anc-b32-bluetooth/p/itm4ba46f72c48ba?pid=ACCGHXDN35GNGFRZ',
  },
  {
    bucket: 'few-reviews',
    expectedReviews: '191 (3.6*)',
    url: 'https://www.flipkart.com/olywin-wireless-neckband-earphones-deep-bass-long-battery-life-bluetooth/p/itm0b027843ed2b7?pid=ACCHNENNZUDRQPU6',
  },
  {
    bucket: 'zero-reviews',
    expectedReviews: '0 (none)',
    url: 'https://www.flipkart.com/sagaft-x1073-wireless-enc-earbuds-touch-control-long-battery-backup-bluetooth/p/itme27cc3a6437c4?pid=ACCHTDGBQBGYHGMY',
  },
  {
    bucket: 'zero-reviews',
    expectedReviews: '0 (none)',
    url: 'https://www.flipkart.com/sagaft-x1043-wireless-enc-earbuds-touch-control-long-battery-backup-bluetooth/p/itmcbb070333bfdb?pid=ACCHTDGA6MZWNZGN',
  },
];

function normText(s) {
  return (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function compareReviewAgainstRenderedCard(review, rawCardText) {
  const normCard = normText(rawCardText);
  const normBody = normText(review.candidate.text);
  const normTitle = normText(review.candidate.title);

  const textMatched =
    (normBody && normCard.includes(normBody.slice(0, Math.min(40, normBody.length)))) ||
    (normTitle && normCard.includes(normTitle));

  let ratingMatched = true;
  if (review.candidate.rating !== undefined) {
    const r = review.candidate.rating;
    const expectedTokens = [String(r), r.toFixed(1)];
    ratingMatched = expectedTokens.some((tok) => normCard.includes(tok));
  }

  let verifiedMatched = true;
  if (review.candidate.verifiedPurchase !== undefined) {
    const domVerified = /verified purchase|certified buyer/i.test(rawCardText);
    verifiedMatched = review.candidate.verifiedPurchase === domVerified;
  }

  let dateMatched = true;
  if (review.candidate.reviewDate) {
    const d = new Date(review.candidate.reviewDate);
    if (!Number.isNaN(d.getTime())) {
      const yearStr = String(d.getUTCFullYear());
      // Allow +/- 1 day UTC vs IST midnight edge when checking year
      dateMatched = normCard.includes(yearStr) || normCard.includes(String(d.getFullYear()));
    }
  }

  let helpfulMatched = true;
  if (review.candidate.helpfulVotes !== undefined) {
    const v = review.candidate.helpfulVotes;
    const normCardNoComma = normCard.replace(/,/g, '');
    if (v === 1) {
      helpfulMatched =
        normCard.includes('one person') ||
        normCard.includes('1 person') ||
        normCard.includes('helpful for 1');
    } else if (v >= 1000) {
      helpfulMatched =
        normCardNoComma.includes(`${Math.floor(v / 1000)}k`) ||
        normCardNoComma.includes(`${(v / 1000).toFixed(1)}k`) ||
        normCardNoComma.includes(String(v));
    } else {
      helpfulMatched = normCardNoComma.includes(String(v));
    }
  }

  return {
    textMatched,
    ratingMatched,
    verifiedMatched,
    dateMatched,
    helpfulMatched,
    allMatched: textMatched && ratingMatched && verifiedMatched && dateMatched && helpfulMatched,
  };
}

async function runOneProduct(baseConfig, item) {
  const rm = new BrowserResourceManager({
    maxActiveBrowsers: 1,
    maxPagesPerJob: 2,
    maxJobDurationMs: 60000,
  });
  const rtConfig = {
    enabled: true,
    browserProvider: 'local',
    headless: true,
    maxConcurrency: 1,
    browserStartTimeoutMs: 30000,
    pageTimeoutMs: 30000,
    jobTimeoutMs: 60000,
    maxPagesPerJob: 2,
    maxReviewsPerProduct: 10,
    maxRetries: 0,
    modelProvider: '',
    modelName: '',
    modelApiKey: '',
    modelBaseUrl: '',
    browserbaseApiKey: '',
    browserbaseProjectId: '',
    chromeExecutablePath: baseConfig.CHROME_EXECUTABLE_PATH || '',
  };

  const sm = new BrowserSessionManager(rtConfig, rm);
  const resolved = MarketplaceResolver.resolve(item.url);
  const adapter = ExtractionFactory.createAdapter(resolved.marketplace);
  const metrics = new StagehandMetricsCollector();
  const startedAt = Date.now();
  let sess = null;
  let result = null;

  try {
    sess = await sm.startSession({ scrapingJobId: `rel-${resolved.externalProductId}` });
    const navRes = await sess.page.goto(resolved.canonicalUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    const status = navRes ? navRes.status() : null;
    const initialCheck = await adapter.detectPageType(sess.page, status);

    if (initialCheck.blocked) {
      result = {
        marketplace: resolved.marketplace,
        externalId: resolved.externalProductId,
        bucket: item.bucket,
        expectedReviews: item.expectedReviews,
        url: item.url,
        status: 'BLOCKED',
        pageType: initialCheck.pageType,
        reason: initialCheck.reason ?? 'Blocked',
        extractedCount: 0,
        fieldChecks: [],
        mismatches: 0,
        durationMs: Date.now() - startedAt,
        activeAfterCleanup: -1,
      };
      return result;
    }

    const baseCtx = {
      page: sess.page,
      stagehand: sess.stagehand,
      resolved,
      currentUrl: await sess.page.url(),
      pageNumber: 1,
      maxReviewsRemaining: 10,
      pageTimeoutMs: 30000,
      allowStagehandFallback: false,
    };

    const product = await adapter.extractProduct(baseCtx);
    const revUrl =
      initialCheck.pageType === 'REVIEW_PAGE'
        ? baseCtx.currentUrl
        : await adapter.buildReviewsPageUrl(baseCtx);

    let reviewHttpStatus = status;
    if (revUrl && revUrl !== baseCtx.currentUrl) {
      const revNavRes = await sess.page.goto(revUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      if (revNavRes) {
        reviewHttpStatus = revNavRes.status();
      }
    }

    const reviewCheck = await adapter.detectPageType(sess.page, reviewHttpStatus);
    if (reviewCheck.blocked) {
      result = {
        marketplace: resolved.marketplace,
        externalId: resolved.externalProductId,
        bucket: item.bucket,
        expectedReviews: item.expectedReviews,
        url: item.url,
        status: 'BLOCKED',
        pageType: reviewCheck.pageType,
        reason: reviewCheck.reason ?? 'Blocked on review page',
        extractedCount: 0,
        fieldChecks: [],
        mismatches: 0,
        durationMs: Date.now() - startedAt,
        activeAfterCleanup: -1,
      };
      return result;
    }

    const pageCtx = { ...baseCtx, currentUrl: await sess.page.url() };
    const bodyPreview = await sess.page.evaluate(() =>
      (document.body?.innerText ?? '').slice(0, 600),
    );

    let extractedPage = null;
    let extractError = null;
    try {
      extractedPage = await ThreeStageExtractionStrategy.extractPageReviews({
        adapter,
        context: pageCtx,
        metrics,
      });
    } catch (err) {
      extractError = err instanceof Error ? err.message : String(err);
    }

    if (!extractedPage) {
      result = {
        marketplace: resolved.marketplace,
        externalId: resolved.externalProductId,
        bucket: item.bucket,
        expectedReviews: item.expectedReviews,
        url: item.url,
        productTitle: product.title,
        status:
          reviewCheck.pageType === 'ERROR_PAGE'
            ? 'ERROR_PAGE'
            : item.bucket.includes('zero-reviews')
              ? 'ZERO_MARKER_MISSING'
              : 'FAILED',
        pageType: reviewCheck.pageType,
        error: extractError,
        bodyHint: bodyPreview.replace(/\s+/g, ' ').slice(0, 220),
        extractedCount: 0,
        fieldChecks: [],
        mismatches: 0,
        durationMs: Date.now() - startedAt,
        activeAfterCleanup: -1,
      };
      return result;
    }

    // Compare each extracted review against raw rendered card text on the live page
    const rawDom = await adapter.extractReviewsDom(pageCtx);
    const fieldChecks = extractedPage.reviews.map((r, i) => {
      const cardText = r.candidate.sourceCardText || rawDom.rawCardTexts[i] || '';
      return {
        index: i,
        rating: r.candidate.rating ?? null,
        hasDate: Boolean(r.candidate.reviewDate),
        verifiedPurchase: r.candidate.verifiedPurchase ?? null,
        helpfulVotes: r.candidate.helpfulVotes ?? null,
        ...compareReviewAgainstRenderedCard(r, cardText),
      };
    });
    const mismatches = fieldChecks.filter((c) => !c.allMatched).length;

    result = {
      marketplace: resolved.marketplace,
      externalId: resolved.externalProductId,
      bucket: item.bucket,
      expectedReviews: item.expectedReviews,
      url: item.url,
      productTitle: product.title,
      status: extractedPage.pageType === 'EMPTY_RESULTS' ? 'EMPTY_RESULTS' : 'PASSED',
      pageType: extractedPage.pageType,
      extractedCount: extractedPage.reviews.length,
      invalidCount: extractedPage.invalidRecords.length,
      fieldChecks,
      mismatches,
      durationMs: Date.now() - startedAt,
      activeAfterCleanup: -1,
    };
    return result;
  } catch (err) {
    result = {
      marketplace: resolved.marketplace,
      externalId: resolved.externalProductId,
      bucket: item.bucket,
      expectedReviews: item.expectedReviews,
      url: item.url,
      status: 'FAILED',
      pageType: 'ERROR_PAGE',
      error: err instanceof Error ? err.message : String(err),
      extractedCount: 0,
      fieldChecks: [],
      mismatches: 0,
      durationMs: Date.now() - startedAt,
      activeAfterCleanup: -1,
    };
    return result;
  } finally {
    if (sess) {
      await sm.closeSession(sess.metadata.sessionId);
    }
    if (result) {
      result.activeAfterCleanup = rm.activeCount;
    }
  }
}

async function runTimeoutAndCleanupCheck(baseConfig) {
  const rm = new BrowserResourceManager(1);
  const rtConfig = {
    browserProvider: 'local',
    headless: true,
    executablePath: '',
    navigationTimeoutMs: 1,
    actionTimeoutMs: 1,
    maxConcurrency: 1,
    maxRetries: 0,
    modelProvider: '',
    modelName: '',
    modelApiKey: '',
    modelBaseUrl: '',
    browserbaseApiKey: '',
    browserbaseProjectId: '',
    chromeExecutablePath: baseConfig.CHROME_EXECUTABLE_PATH || '',
  };
  const sm = new BrowserSessionManager(rtConfig, rm);
  let sess = null;
  let activeCountBeforeCleanup = 0;
  let caughtErrorName = null;
  let caughtErrorMessage = null;
  let cleanupReport = null;

  try {
    sess = await sm.startSession({ scrapingJobId: 'rel-timeout-cleanup' });
    activeCountBeforeCleanup = rm.activeCount;
    await sess.page.goto('https://www.amazon.in/dp/B09XS7JWHH', {
      waitUntil: 'domcontentloaded',
      timeout: 1,
    });
  } catch (err) {
    caughtErrorName = err instanceof Error ? err.name : 'Error';
    caughtErrorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    if (sess) {
      cleanupReport = await sm.closeSession(sess.metadata.sessionId);
    }
  }

  return {
    timedOutAsExpected: Boolean(caughtErrorMessage),
    errorName: caughtErrorName,
    errorMessage: caughtErrorMessage,
    activeCountBeforeCleanup,
    activeCountAfterCleanup: rm.activeCount,
    cleanupReport,
  };
}

const config = loadConfig({ ...process.env, NODE_ENV: 'test' });
const allTargets = [...AMAZON_PRODUCTS, ...FLIPKART_PRODUCTS];
const results = [];

for (const item of allTargets) {
  const res = await runOneProduct(config, item);
  results.push(res);
  process.stdout.write(
    `[${res.marketplace.toUpperCase()}] ${res.externalId} (${res.bucket}) => ${res.status} | extracted=${res.extractedCount} mismatches=${res.mismatches} | ${res.durationMs}ms\n`,
  );
}

// Repeated runs test (3 consecutive runs on 1 Amazon + 1 Flipkart)
const repeatedChecks = [];
for (const target of [AMAZON_PRODUCTS[1], FLIPKART_PRODUCTS[2]]) {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    runs.push(await runOneProduct(config, target));
  }
  repeatedChecks.push({
    marketplace: target.url.includes('amazon') ? 'amazon' : 'flipkart',
    url: target.url,
    statuses: runs.map((r) => r.status),
    extractedCounts: runs.map((r) => r.extractedCount),
    consistentCount: new Set(runs.map((r) => r.extractedCount)).size === 1,
  });
}

const timeoutCheck = await runTimeoutAndCleanupCheck(config);
process.stdout.write(
  `[TIMEOUT_CLEANUP] timedOut=${timeoutCheck.timedOutAsExpected} activeBefore=${timeoutCheck.activeCountBeforeCleanup} activeAfter=${timeoutCheck.activeCountAfterCleanup}\n`,
);

// Rate limit classification verification (without spoofing/bypassing live marketplace limits)
const rateLimitCheck = PageAccessDetector.classify({
  url: 'https://www.amazon.in/dp/B09XS7JWHH',
  title: 'Service Unavailable',
  bodyText: 'Too many requests',
  httpStatus: 429,
});

const outDir = resolve(process.cwd(), 'artifacts/stagehand-live-reliability');
mkdirSync(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  amazonCount: AMAZON_PRODUCTS.length,
  flipkartCount: FLIPKART_PRODUCTS.length,
  results,
  repeatedChecks,
  timeoutCheck,
  rateLimitCheck,
};
writeFileSync(resolve(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
process.stdout.write(`RELIABILITY_DONE => ${resolve(outDir, 'report.json')}\n`);

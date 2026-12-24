import type { AppConfig } from '@producttruth/config';
import {
  ApifyActorsScrapingProvider,
  type ApifyActorsProviderOptions,
  type ScrapingProvider,
  type ScrapingRunStatus,
} from '@producttruth/scraping-contracts';

export function buildApifyProviderOptions(config: AppConfig): ApifyActorsProviderOptions {
  return {
    baseUrl: config.APIFY_ACTOR_SERVICE_URL,
    flipkartActorId: config.APIFY_FLIPKART_ACTOR_ID,
    amazonActorId: config.APIFY_AMAZON_ACTOR_ID,
    requestTimeoutMs: config.APIFY_REQUEST_TIMEOUT_MS,
    runTimeoutMs: config.APIFY_RUN_TIMEOUT_MS,
    pollIntervalMs: config.APIFY_POLL_INTERVAL_MS,
    pollTimeoutMs: config.APIFY_POLL_TIMEOUT_MS,
    maxDurationMs: config.APIFY_MAX_DURATION_MS,
    maxReviewsPerProduct: config.APIFY_MAX_REVIEWS_PER_PRODUCT,
    maxPagesPerRun: config.APIFY_MAX_PAGES_PER_RUN,
    amazonSort: config.APIFY_AMAZON_SORT,
    token: config.APIFY_API_TOKEN || config.APIFY_TOKEN,
    proxyUrl: config.APIFY_PROXY_URL,
    flipkartProxyUrl: config.APIFY_FLIPKART_PROXY_URL,
    amazonProxyUrl: config.APIFY_AMAZON_PROXY_URL,
  };
}

export function createApifyScrapingProvider(config: AppConfig): ApifyActorsScrapingProvider {
  return new ApifyActorsScrapingProvider(buildApifyProviderOptions(config));
}

export interface ScrapingPollPolicy {
  intervalMs: number;
  timeoutMs: number;
  maxAttempts: number;
}

export function resolveScrapingPollPolicy(
  providerName: string,
  config: AppConfig,
): ScrapingPollPolicy {
  let intervalMs = 1000;
  let timeoutMs = 30000;

  if (providerName === 'apify') {
    intervalMs = config.APIFY_POLL_INTERVAL_MS;
    timeoutMs = Math.min(config.APIFY_POLL_TIMEOUT_MS, config.APIFY_MAX_DURATION_MS);
  } else if (providerName === 'hermes-browser') {
    timeoutMs = config.BROWSER_JOB_TIMEOUT_MS;
  } else if (providerName === 'stagehand') {
    timeoutMs = config.STAGEHAND_JOB_TIMEOUT_MS;
  }

  const safeIntervalMs = Math.max(1, Math.round(intervalMs));
  const safeTimeoutMs = Math.max(safeIntervalMs, Math.round(timeoutMs));
  return {
    intervalMs: safeIntervalMs,
    timeoutMs: safeTimeoutMs,
    maxAttempts: Math.max(1, Math.ceil(safeTimeoutMs / safeIntervalMs)),
  };
}

export async function waitForScrapingRunStatus(params: {
  provider: ScrapingProvider;
  runId: string;
  config: AppConfig;
  isCancelled: () => boolean | Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ cancelled: boolean; timedOut: boolean; status: ScrapingRunStatus }> {
  const policy = resolveScrapingPollPolicy(params.provider.name, params.config);
  const sleep = params.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + policy.timeoutMs;
  let status = await params.provider.getRunStatus(params.runId);
  let attempts = 0;

  while (
    (status.status === 'READY' || status.status === 'RUNNING') &&
    Date.now() < deadline &&
    attempts < policy.maxAttempts
  ) {
    if (await params.isCancelled()) {
      await params.provider.cancel(params.runId);
      return { cancelled: true, timedOut: false, status };
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(policy.intervalMs, remainingMs));
    attempts++;
    status = await params.provider.getRunStatus(params.runId);
  }

  const stillActive = status.status === 'READY' || status.status === 'RUNNING';
  return { cancelled: false, timedOut: stillActive, status };
}

export interface RawProductMetadata {
  productName?: string;
  brand?: string;
  category?: string;
}

export function extractProductMetadataFromRawItems(
  items: Record<string, unknown>[],
): RawProductMetadata {
  const result: RawProductMetadata = {};
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const nested =
      item.product && typeof item.product === 'object'
        ? (item.product as Record<string, unknown>)
        : undefined;
    if (!result.productName) {
      for (const candidate of [item.productName, item.product_name, nested?.title]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          result.productName = candidate.trim();
          break;
        }
      }
    }
    if (!result.brand) {
      for (const candidate of [item.brand, nested?.brand]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          result.brand = candidate.trim();
          break;
        }
      }
    }
    if (!result.category) {
      for (const candidate of [item.category, nested?.category]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          result.category = candidate.trim();
          break;
        }
      }
    }
    if (result.productName && result.brand && result.category) break;
  }
  return result;
}

export interface ScrapingIssueSummary {
  errorCode: string;
  errorMessage: string;
}

export function summarizeScrapingIssue(params: {
  rawItems: Record<string, unknown>[];
  acceptedReviewCount: number;
}): ScrapingIssueSummary | null {
  if (params.acceptedReviewCount > 0) return null;

  const errorItems = params.rawItems.filter(
    (item) =>
      (typeof item.error === 'string' && item.error.trim().length > 0) ||
      (typeof item.errorDescription === 'string' && item.errorDescription.trim().length > 0),
  );

  if (errorItems.length > 0) {
    const codes = [
      ...new Set(
        errorItems
          .map((item) => (typeof item.error === 'string' ? item.error.trim() : ''))
          .filter(Boolean),
      ),
    ];
    const descriptions = [
      ...new Set(
        errorItems
          .map((item) =>
            typeof item.errorDescription === 'string'
              ? item.errorDescription.trim()
              : typeof item.error === 'string'
                ? item.error.trim()
                : '',
          )
          .filter(Boolean),
      ),
    ];
    const combined = `${codes.join(' ')} ${descriptions.join(' ')}`;
    const signInGate =
      /sign[\s_-]*in|cookie|logged[\s_-]*out/i.test(combined) &&
      /sign[\s_-]*in|gate|cookie|logged[\s_-]*out/i.test(combined);
    const message = descriptions.join('; ') || codes.join('; ') || 'unknown scraper error';

    if (signInGate) {
      return {
        errorCode: 'AMAZON_SIGN_IN_REQUIRED',
        errorMessage:
          `Amazon returned a sign-in gate instead of customer reviews. ${message} No review evidence was synthesized. Configure AMAZON_COOKIE on the actor service to collect Amazon reviews.`.slice(
            0,
            1200,
          ),
      };
    }

    return {
      errorCode: 'SCRAPING_ERROR_ITEMS',
      errorMessage: `Scraping returned error item(s) instead of customer reviews${
        codes.length > 0 ? ` (${codes.join(', ')})` : ''
      }: ${message}. No review evidence was synthesized.`.slice(0, 1200),
    };
  }

  if (params.rawItems.length === 0) {
    return {
      errorCode: 'NO_REVIEWS_COLLECTED',
      errorMessage: 'Scraping completed without returning any review records.',
    };
  }

  return {
    errorCode: 'NO_VALID_REVIEWS',
    errorMessage: `Scraped ${params.rawItems.length} record(s), but none passed review normalization.`,
  };
}

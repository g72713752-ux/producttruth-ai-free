import { randomUUID } from 'node:crypto';
import type {
  DatasetPage,
  ProviderHealth,
  ScrapingInput,
  ScrapingProvider,
  ScrapingRun,
  ScrapingRunState,
  ScrapingRunStatus,
} from '../index.js';

export const APIFY_FLIPKART_ACTOR_ID = 'MgqDrxBkXJGDF4P7I';
export const APIFY_AMAZON_ACTOR_ID = 'R8WeJwLuzLZ6g4Bkk';
export const APIFY_ACTOR_SERVICE_DEFAULT_URL = 'http://127.0.0.1:8090';

export type ApifyAmazonSort = 'helpful' | 'recent';

export interface ApifyActorsProviderOptions {
  [key: string]: unknown;
  baseUrl?: string;
  actorServiceUrl?: string;
  flipkartActorId?: string;
  amazonActorId?: string;
  requestTimeoutMs?: number;
  runTimeoutMs?: number;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  maxDurationMs?: number;
  maxReviewsPerProduct?: number;
  maxPagesPerRun?: number;
  amazonSort?: ApifyAmazonSort;
  token?: string;
  apiToken?: string;
  proxyUrl?: string;
  flipkartProxyUrl?: string;
  amazonProxyUrl?: string;
  fetchImpl?: typeof fetch;
}

interface ActorServiceRunResponse {
  runId?: string;
  actor?: string;
  status?: string;
  items?: Record<string, unknown>[];
  meta?: Record<string, unknown>;
  error?: string | null;
  startedAt?: string;
  finishedAt?: string;
  datasetId?: string | null;
}

interface StoredApifyRun {
  runId: string;
  datasetId: string;
  input: ScrapingInput;
  status: ScrapingRunState;
  startedAt: string;
  finishedAt: string | null;
  items: Record<string, unknown>[];
  meta?: Record<string, unknown>;
  errorMessage?: string;
  cancelled: boolean;
}

function trimBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function extractActorSourceIds(payload: unknown): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of ['sourceActorId', 'source_actor_id', 'actorId']) {
      const candidate = record[key];
      if (typeof candidate === 'string' && candidate.trim()) {
        ids.add(candidate.trim());
      }
    }
    for (const child of Object.values(record)) {
      if (child && typeof child === 'object') visit(child);
    }
  };
  visit(payload);
  return [...ids];
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * ScrapingProvider backed by the local Apify Actor clone HTTP service.
 *
 * Uses Node 22's built-in fetch (no npm dependency, no shell/Python bridge).
 * The local service executes both actors synchronously and returns the complete
 * dataset in the POST /api/run/<marketplace> response, so the provider stores
 * the returned items in memory and serves them through getDatasetItems().
 */
export class ApifyActorsScrapingProvider implements ScrapingProvider {
  readonly name = 'apify';

  private readonly baseUrl: string;
  private readonly flipkartActorId: string;
  private readonly amazonActorId: string;
  private readonly requestTimeoutMs: number;
  private readonly runTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly pollTimeoutMs: number;
  private readonly maxDurationMs: number;
  private readonly maxReviewsPerProduct: number;
  private readonly maxPagesPerRun: number;
  private readonly amazonSort: ApifyAmazonSort;
  private readonly token: string;
  private readonly proxyUrl: string;
  private readonly flipkartProxyUrl: string;
  private readonly amazonProxyUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly runs = new Map<string, StoredApifyRun>();
  private readonly datasets = new Map<string, Record<string, unknown>[]>();

  constructor(options: ApifyActorsProviderOptions = {}) {
    const str = (value: unknown): string | undefined =>
      typeof value === 'string' ? value.trim() : undefined;
    const num = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value)
        ? value
        : typeof value === 'string' && value.trim() && Number.isFinite(Number(value))
          ? Number(value)
          : undefined;
    const configuredBase =
      str(options.baseUrl) ||
      str(options.actorServiceUrl) ||
      str(options.APIFY_ACTOR_SERVICE_URL) ||
      APIFY_ACTOR_SERVICE_DEFAULT_URL;
    this.baseUrl = trimBaseUrl(configuredBase);
    this.flipkartActorId =
      str(options.flipkartActorId) ||
      str(options.APIFY_FLIPKART_ACTOR_ID) ||
      APIFY_FLIPKART_ACTOR_ID;
    this.amazonActorId =
      str(options.amazonActorId) || str(options.APIFY_AMAZON_ACTOR_ID) || APIFY_AMAZON_ACTOR_ID;
    this.requestTimeoutMs =
      num(options.requestTimeoutMs) ?? num(options.APIFY_REQUEST_TIMEOUT_MS) ?? 15000;
    this.runTimeoutMs = num(options.runTimeoutMs) ?? num(options.APIFY_RUN_TIMEOUT_MS) ?? 300000;
    this.pollIntervalMs =
      num(options.pollIntervalMs) ?? num(options.APIFY_POLL_INTERVAL_MS) ?? 1000;
    this.pollTimeoutMs = num(options.pollTimeoutMs) ?? num(options.APIFY_POLL_TIMEOUT_MS) ?? 180000;
    this.maxDurationMs = num(options.maxDurationMs) ?? num(options.APIFY_MAX_DURATION_MS) ?? 240000;
    this.maxReviewsPerProduct =
      num(options.maxReviewsPerProduct) ?? num(options.APIFY_MAX_REVIEWS_PER_PRODUCT) ?? 100;
    this.maxPagesPerRun = num(options.maxPagesPerRun) ?? num(options.APIFY_MAX_PAGES_PER_RUN) ?? 20;
    const configuredSort = str(options.amazonSort) ?? str(options.APIFY_AMAZON_SORT) ?? 'helpful';
    this.amazonSort = configuredSort === 'recent' ? 'recent' : 'helpful';
    this.token =
      str(options.token) ||
      str(options.apiToken) ||
      str(options.APIFY_API_TOKEN) ||
      str(options.APIFY_TOKEN) ||
      '';
    const defaultProxy = str(options.proxyUrl) || str(options.APIFY_PROXY_URL) || '';
    this.proxyUrl = defaultProxy;
    this.flipkartProxyUrl =
      str(options.flipkartProxyUrl) || str(options.APIFY_FLIPKART_PROXY_URL) || this.proxyUrl;
    this.amazonProxyUrl =
      str(options.amazonProxyUrl) || str(options.APIFY_AMAZON_PROXY_URL) || this.proxyUrl;
    this.fetchImpl =
      (options.fetchImpl as typeof fetch | undefined) ??
      ((globalThis as { fetch: typeof fetch }).fetch as typeof fetch);
  }

  get maxAllowedReviews(): number {
    return this.maxReviewsPerProduct;
  }

  get actorServiceUrl(): string {
    return this.baseUrl;
  }

  getActorId(marketplace: ScrapingInput['marketplace']): string {
    return marketplace === 'amazon' ? this.amazonActorId : this.flipkartActorId;
  }

  private buildHeaders(includeBody: boolean): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (includeBody) headers['Content-Type'] = 'application/json';
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async requestJson(
    path: string,
    init: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs: number },
  ): Promise<{ ok: boolean; status: number; data: unknown; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: this.buildHeaders(init.body !== undefined),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: controller.signal,
      });
      const text =
        typeof response.text === 'function'
          ? await response.text()
          : response.json
            ? JSON.stringify(await response.json())
            : '';
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      const ok =
        typeof response.ok === 'boolean'
          ? response.ok
          : response.status >= 200 && response.status < 300;
      return { ok, status: response.status, data, text };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(
          `Apify actor service request timed out after ${init.timeoutMs}ms (${path})`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async validateInput(input: ScrapingInput): Promise<void> {
    if (input.marketplace !== 'amazon' && input.marketplace !== 'flipkart') {
      throw new Error(
        `ApifyActorsScrapingProvider: unsupported marketplace "${input.marketplace}"`,
      );
    }
    if (!input.productExternalId || !input.canonicalUrl) {
      throw new Error(
        'ApifyActorsScrapingProvider: productExternalId and canonicalUrl are required',
      );
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.canonicalUrl);
    } catch {
      throw new Error('ApifyActorsScrapingProvider: canonicalUrl must be a valid URL');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('ApifyActorsScrapingProvider: canonicalUrl must use http or https');
    }
    if (!Number.isInteger(input.maxReviews) || input.maxReviews < 1 || input.maxReviews > 5000) {
      throw new Error('ApifyActorsScrapingProvider: maxReviews must be between 1 and 5000');
    }
    if (!this.baseUrl) {
      throw new Error('ApifyActorsScrapingProvider: actor service base URL is not configured');
    }
  }

  buildRunPayload(input: ScrapingInput): Record<string, unknown> {
    if (input.marketplace === 'flipkart') {
      const proxyUrl = this.flipkartProxyUrl;
      const pagesForRequested = Math.ceil(input.maxReviews / 10);
      return {
        startUrl: input.canonicalUrl,
        results_wanted: input.maxReviews,
        max_pages: Math.min(200, Math.max(this.maxPagesPerRun, pagesForRequested)),
        ...(proxyUrl ? { proxyConfiguration: { proxyUrl } } : {}),
      };
    }

    const proxyUrl = this.amazonProxyUrl;
    return {
      productUrls: [{ url: input.canonicalUrl }],
      maxReviews: input.maxReviews,
      includeGdprSensitive: false,
      sort: this.amazonSort,
      filterByRatings: ['allStars'],
      reviewsUseProductVariantFilter: false,
      reviewsFilterByKeywords: [],
      scrapeProductDetails: true,
      reviewsAlwaysSaveCategoryData: false,
      deduplicateRedirectedAsins: true,
      ...(proxyUrl ? { proxyConfiguration: { proxyUrl } } : {}),
    };
  }

  async start(input: ScrapingInput): Promise<ScrapingRun> {
    await this.validateInput(input);

    const startedAt = new Date().toISOString();
    const endpoint = input.marketplace === 'amazon' ? '/api/run/amazon' : '/api/run/flipkart';
    const payload = this.buildRunPayload(input);
    const effectiveTimeoutMs = Math.max(1, Math.min(this.runTimeoutMs, this.maxDurationMs));

    let response: { ok: boolean; status: number; data: unknown; text: string };
    try {
      response = await this.requestJson(endpoint, {
        method: 'POST',
        body: payload,
        timeoutMs: effectiveTimeoutMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Apify actor service request failed for ${input.marketplace}: ${message}`);
    }

    if (!response.ok) {
      const detail =
        isObjectRecord(response.data) && typeof response.data.detail === 'string'
          ? response.data.detail
          : response.text.slice(0, 400);
      throw new Error(
        `Apify actor service returned HTTP ${response.status} for ${endpoint}${
          detail ? `: ${detail}` : ''
        }`,
      );
    }

    if (!isObjectRecord(response.data)) {
      throw new Error(`Apify actor service returned an invalid JSON response for ${endpoint}`);
    }
    const data = response.data as ActorServiceRunResponse;
    const runId =
      typeof data.runId === 'string' && data.runId.trim()
        ? data.runId.trim()
        : `apify-${randomUUID()}`;
    const items = Array.isArray(data.items) ? data.items : [];
    const errorMessage =
      typeof data.error === 'string' && data.error.trim() ? data.error.trim() : undefined;

    let status: ScrapingRunState = 'SUCCEEDED';
    if (errorMessage) {
      status = 'FAILED';
    } else if (
      data.status === 'FAILED' ||
      data.status === 'TIMED_OUT' ||
      data.status === 'ABORTED'
    ) {
      status = data.status;
    }

    const datasetId =
      typeof data.datasetId === 'string' && data.datasetId.trim()
        ? data.datasetId.trim()
        : `apify-ds-${runId}`;
    const finishedAt =
      typeof data.finishedAt === 'string' && data.finishedAt.trim()
        ? data.finishedAt
        : status === 'SUCCEEDED' || status === 'FAILED' || status === 'TIMED_OUT'
          ? new Date().toISOString()
          : null;

    const storedRun: StoredApifyRun = {
      runId,
      datasetId,
      input,
      status,
      startedAt:
        typeof data.startedAt === 'string' && data.startedAt.trim() ? data.startedAt : startedAt,
      finishedAt,
      items,
      meta: isObjectRecord(data.meta) ? data.meta : undefined,
      errorMessage,
      cancelled: false,
    };
    this.runs.set(runId, storedRun);
    this.datasets.set(datasetId, items);
    if (datasetId !== runId) {
      this.datasets.set(runId, items);
    }

    return {
      runId,
      provider: this.name,
      actorId: this.getActorId(input.marketplace),
      datasetId,
      status,
      startedAt: storedRun.startedAt,
      estimatedCostUsd: 0,
    };
  }

  async getRunStatus(runId: string): Promise<ScrapingRunStatus> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Apify run not found: ${runId}`);
    }
    return {
      runId,
      datasetId: run.datasetId,
      status: run.cancelled ? 'ABORTED' : run.status,
      finishedAt: run.cancelled ? new Date().toISOString() : run.finishedAt,
      actualCostUsd: 0,
      currency: 'USD',
      ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    };
  }

  getRunMeta(runId: string): Record<string, unknown> | undefined {
    return this.runs.get(runId)?.meta;
  }

  async getDatasetItems(datasetId: string, cursor?: string): Promise<DatasetPage> {
    const items = this.datasets.get(datasetId);
    if (!items) {
      throw new Error(`Apify dataset not found: ${datasetId}`);
    }
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0;
    const pageSize = 100;
    const slice = items.slice(safeOffset, safeOffset + pageSize);
    const nextOffset = safeOffset + pageSize;
    return {
      datasetId,
      items: slice,
      nextCursor: nextOffset < items.length ? String(nextOffset) : null,
      totalCount: items.length,
    };
  }

  async cancel(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    run.cancelled = true;
    run.status = 'ABORTED';
    run.finishedAt = new Date().toISOString();
  }

  async listActors(): Promise<Record<string, unknown> | null> {
    const response = await this.requestJson('/api/actors', {
      method: 'GET',
      timeoutMs: this.requestTimeoutMs,
    });
    if (!response.ok || !isObjectRecord(response.data)) {
      return null;
    }
    return response.data;
  }

  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const health = await this.requestJson('/health', {
        method: 'GET',
        timeoutMs: this.requestTimeoutMs,
      });
      if (!health.ok || !isObjectRecord(health.data) || health.data.ok !== true) {
        return {
          provider: this.name,
          healthy: false,
          message: `Apify actor service health check failed (HTTP ${health.status})`,
          checkedAt,
        };
      }

      let actorsNote = '';
      try {
        const actorsPayload = await this.listActors();
        if (actorsPayload) {
          const sourceIds = extractActorSourceIds(actorsPayload);
          if (sourceIds.length > 0) {
            const missing = [this.flipkartActorId, this.amazonActorId].filter(
              (id) => !sourceIds.includes(id),
            );
            if (missing.length > 0) {
              return {
                provider: this.name,
                healthy: false,
                message: `Apify actor service is missing configured actor ID(s): ${missing.join(', ')}`,
                checkedAt,
              };
            }
            actorsNote = `; actors ${this.flipkartActorId}/${this.amazonActorId} available`;
          }
        }
      } catch {
        // /health already confirmed service liveness; actor catalog is best-effort metadata.
      }

      return {
        provider: this.name,
        healthy: true,
        message: `Apify actor service reachable at ${this.baseUrl}${actorsNote}`,
        checkedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        provider: this.name,
        healthy: false,
        message: `Apify actor service unreachable at ${this.baseUrl}: ${message}`,
        checkedAt,
      };
    }
  }
}

export {
  ApifyActorsScrapingProvider as ApifyActorsProvider,
  ApifyActorsScrapingProvider as ApifyScrapingProvider,
};

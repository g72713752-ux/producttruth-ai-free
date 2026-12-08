import type {
  DatasetPage,
  ProviderHealth,
  ScrapingInput,
  ScrapingProvider,
  ScrapingRun,
  ScrapingRunStatus,
} from '../index.js';
import { ActorConfigRegistry, ApifyErrorMapper, ApifyUsageTracker } from './apify-helpers.js';

export interface ApifyClientOptions {
  apiToken: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface ApifyRunApiResponse {
  data: {
    id: string;
    actId: string;
    status: string;
    defaultDatasetId?: string;
    startedAt?: string;
    finishedAt?: string;
    usageTotalUsd?: number;
  };
}

interface ApifyDatasetApiResponse {
  items?: Record<string, unknown>[];
  total?: number;
  offset?: number;
  limit?: number;
}

export class ApifyClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ApifyClientOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://api.apify.com/v2').replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.options.apiToken) {
      throw new Error('APIFY_API_TOKEN is not configured.');
    }

    const url = `${this.baseUrl}${path}`;
    const response = await this.fetchImpl(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.options.apiToken}`,
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Apify API error ${response.status}: ${errText.slice(0, 300)}`);
    }

    return (await response.json()) as T;
  }

  async getDatasetItemsPage(
    datasetId: string,
    offset: number,
    limit: number,
  ): Promise<ApifyDatasetApiResponse> {
    if (!this.options.apiToken) {
      throw new Error('APIFY_API_TOKEN is not configured.');
    }

    const url = `${this.baseUrl}/datasets/${encodeURIComponent(datasetId)}/items?format=json&clean=true&offset=${offset}&limit=${limit}`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.options.apiToken}`,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Apify dataset read error ${response.status}: ${errText.slice(0, 300)}`);
    }

    const totalHeader = response.headers.get('x-apify-pagination-total');
    const items = (await response.json()) as Record<string, unknown>[];
    const total = totalHeader ? Number.parseInt(totalHeader, 10) : offset + items.length;
    return {
      items,
      total: Number.isNaN(total) ? offset + items.length : total,
      offset,
      limit,
    };
  }
}

export class ApifyActorRunner {
  constructor(
    private readonly client: ApifyClient,
    private readonly registry: ActorConfigRegistry,
    private readonly webhookUrl?: string,
  ) {}

  async startActorRun(input: ScrapingInput): Promise<ScrapingRun> {
    const actorConfig = this.registry.get(input.marketplace);
    const maxItems = Math.min(input.maxReviews, actorConfig.maxItemsPerRun);
    const actorInput = actorConfig.buildActorInput({
      canonicalUrl: input.canonicalUrl,
      externalProductId: input.productExternalId,
      countryCode: input.countryCode,
      maxReviews: maxItems,
    });

    const webhooksParam = this.webhookUrl
      ? `&webhooks=${encodeURIComponent(
          Buffer.from(
            JSON.stringify([
              {
                eventTypes: [
                  'ACTOR.RUN.SUCCEEDED',
                  'ACTOR.RUN.FAILED',
                  'ACTOR.RUN.ABORTED',
                  'ACTOR.RUN.TIMED_OUT',
                ],
                requestUrl: this.webhookUrl,
              },
            ]),
          ).toString('base64'),
        )}`
      : '';

    const encodedActorId = encodeURIComponent(actorConfig.actorId);
    const result = await this.client.requestJson<ApifyRunApiResponse>(
      `/acts/${encodedActorId}/runs?waitForFinish=0${webhooksParam}`,
      {
        method: 'POST',
        body: JSON.stringify(actorInput),
      },
    );

    return {
      runId: result.data.id,
      provider: 'apify',
      actorId: result.data.actId || actorConfig.actorId,
      datasetId: result.data.defaultDatasetId ?? null,
      status: ApifyErrorMapper.mapActorStatus(result.data.status),
      startedAt: result.data.startedAt ?? new Date().toISOString(),
      estimatedCostUsd: ApifyUsageTracker.estimateRunCostUsd(maxItems),
    };
  }
}

export class ApifyRunMonitor {
  constructor(private readonly client: ApifyClient) {}

  async getStatus(runId: string): Promise<ScrapingRunStatus> {
    const result = await this.client.requestJson<ApifyRunApiResponse>(
      `/actor-runs/${encodeURIComponent(runId)}`,
      { method: 'GET' },
    );

    return {
      runId: result.data.id,
      datasetId: result.data.defaultDatasetId ?? null,
      status: ApifyErrorMapper.mapActorStatus(result.data.status),
      finishedAt: result.data.finishedAt ?? null,
      actualCostUsd:
        typeof result.data.usageTotalUsd === 'number' ? result.data.usageTotalUsd : null,
      currency: 'USD',
    };
  }

  async abortRun(runId: string): Promise<void> {
    await this.client.requestJson(`/actor-runs/${encodeURIComponent(runId)}/abort`, {
      method: 'POST',
    });
  }
}

export class ApifyDatasetReader {
  constructor(
    private readonly client: ApifyClient,
    private readonly pageSize = 50,
  ) {}

  async readPage(datasetId: string, cursor?: string): Promise<DatasetPage> {
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    const page = await this.client.getDatasetItemsPage(datasetId, offset, this.pageSize);
    const items = page.items ?? [];
    const totalCount = page.total ?? offset + items.length;
    const nextOffset = offset + items.length;

    return {
      datasetId,
      items,
      nextCursor:
        items.length === this.pageSize && nextOffset < totalCount ? String(nextOffset) : null,
      totalCount,
    };
  }
}

export class ApifyScrapingProvider implements ScrapingProvider {
  readonly name = 'apify';
  private readonly client: ApifyClient;
  private readonly runner: ApifyActorRunner;
  private readonly monitor: ApifyRunMonitor;
  private readonly reader: ApifyDatasetReader;

  constructor(params: {
    apiToken: string;
    registry: ActorConfigRegistry;
    webhookUrl?: string;
    baseUrl?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.client = new ApifyClient({
      apiToken: params.apiToken,
      baseUrl: params.baseUrl,
      timeoutMs: params.timeoutMs,
      fetchImpl: params.fetchImpl,
    });
    this.runner = new ApifyActorRunner(this.client, params.registry, params.webhookUrl);
    this.monitor = new ApifyRunMonitor(this.client);
    this.reader = new ApifyDatasetReader(this.client);
    this.registry = params.registry;
  }

  private readonly registry: ActorConfigRegistry;

  async validateInput(input: ScrapingInput): Promise<void> {
    if (!this.registry.has(input.marketplace)) {
      throw new Error(`No qualified Apify Actor registered for ${input.marketplace}`);
    }
    if (!input.canonicalUrl || !input.productExternalId) {
      throw new Error('canonicalUrl and productExternalId are required for Apify scraping');
    }
    if (input.maxReviews < 1 || input.maxReviews > 500) {
      throw new Error('maxReviews must be between 1 and 500');
    }
  }

  async start(input: ScrapingInput): Promise<ScrapingRun> {
    await this.validateInput(input);
    return this.runner.startActorRun(input);
  }

  async getRunStatus(runId: string): Promise<ScrapingRunStatus> {
    return this.monitor.getStatus(runId);
  }

  async getDatasetItems(datasetId: string, cursor?: string): Promise<DatasetPage> {
    return this.reader.readPage(datasetId, cursor);
  }

  async cancel(runId: string): Promise<void> {
    await this.monitor.abortRun(runId);
  }

  async healthCheck(): Promise<ProviderHealth> {
    try {
      await this.client.requestJson<{ data: { id: string } }>('/users/me', { method: 'GET' });
      return {
        provider: this.name,
        healthy: true,
        message: 'Apify API token verified and reachable',
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      const mapped = ApifyErrorMapper.mapError(error);
      return {
        provider: this.name,
        healthy: false,
        message: mapped.message,
        checkedAt: new Date().toISOString(),
      };
    }
  }
}

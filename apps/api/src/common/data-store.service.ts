import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  hasLiveApifyConfig,
  hasLiveSupabaseConfig,
  loadConfig,
  type AppConfig,
} from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { createLocalDomainRepositories, type DomainRepositories } from './repositories';
import { SupabasePersistenceRepository } from './supabase-persistence.repository';
import type { LocalDatabaseState } from './data-store.types';

function createInitialState(config: AppConfig): LocalDatabaseState {
  return {
    profiles: [],
    userRoles: [],
    products: [],
    productListings: [],
    analysisJobs: [],
    scrapingJobs: [],
    scrapingRuns: [],
    browserSessions: [],
    browserRuns: [],
    browserEvents: [],
    scrapingPageCheckpoints: [],
    reviewExtractionAttempts: [],
    webhookEvents: [],
    rawDatasetFiles: [],
    reviews: [],
    reviewQualityChecks: [],
    reviewAnalyses: [],
    reviewAspects: [],
    productAspectSummaries: [],
    productInsights: [],
    truthScores: [],
    scoreSnapshots: [],
    savedProducts: [],
    productComparisons: [],
    assistantConversations: [],
    assistantMessages: [],
    datasets: [
      {
        id: '11111111-1111-4111-8111-111111111101',
        user_id: null,
        name: 'Amazon India — Sample Wireless ANC Headphones (22 Reviews)',
        description:
          'Explicitly labeled synthetic sample dataset demonstrating positive, mixed, and negative feedback with aspect mentions.',
        marketplace: 'amazon',
        mode: 'sample',
        is_sample: true,
        review_count: 22,
        storage_bucket: null,
        storage_path: 'fixtures/amazon/sony-wh1000xm5-sample.json',
        status: 'READY',
        created_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: '11111111-1111-4111-8111-111111111102',
        user_id: null,
        name: 'Flipkart India — Sample 5G Smartphone 128GB (21 Reviews)',
        description:
          'Explicitly labeled synthetic sample dataset demonstrating Flipkart electronics reviews across camera, display, battery, and thermals.',
        marketplace: 'flipkart',
        mode: 'sample',
        is_sample: true,
        review_count: 21,
        storage_bucket: null,
        storage_path: 'fixtures/flipkart/nothing-phone-2a-sample.json',
        status: 'READY',
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    dataLabUsage: [],
    usageLedger: [],
    apiCredentials: [],
    auditLogs: [],
    systemSettings: {
      'scraping.kill_switch': { enabled: false, reason: null },
      'scraping.daily_global_budget_usd': { limit: config.DAILY_GLOBAL_SCRAPE_BUDGET_USD },
      'quotas.free_tier': {
        reviewsPerProduct: config.DEFAULT_FREE_REVIEWS_PER_PRODUCT,
        productsPerDay: config.DEFAULT_FREE_PRODUCTS_PER_DAY,
        concurrentJobs: config.DEFAULT_FREE_CONCURRENT_JOBS,
        dailyReviews: config.DEFAULT_FREE_DAILY_REVIEWS,
      },
    },
    providerConfigs: [
      {
        providerType: 'scraping',
        providerName: 'fixture',
        enabled: true,
        configJson: { mode: 'sample-only' },
      },
      {
        providerType: 'scraping',
        providerName: 'apify',
        enabled: hasLiveApifyConfig(config),
        configJson: {
          actorServiceUrl: config.APIFY_ACTOR_SERVICE_URL,
          flipkartActorId: config.APIFY_FLIPKART_ACTOR_ID,
          amazonActorId: config.APIFY_AMAZON_ACTOR_ID,
        },
      },
      {
        providerType: 'scraping',
        providerName: 'stagehand',
        enabled: config.SCRAPING_PROVIDER === 'stagehand',
        configJson: {
          browserProvider: config.STAGEHAND_BROWSER_PROVIDER,
          headless: config.STAGEHAND_HEADLESS,
          maxConcurrency: config.STAGEHAND_BROWSER_MAX_CONCURRENCY,
        },
      },
      {
        providerType: 'ai',
        providerName: 'mock',
        enabled: true,
        configJson: { deterministic: true },
      },
      {
        providerType: 'ai',
        providerName: config.AI_PROVIDER === 'mock' ? 'tokenrouter' : config.AI_PROVIDER,
        enabled: config.AI_PROVIDER !== 'mock',
        configJson: {
          model: config.AI_MODEL,
          baseUrl: config.OPENAI_BASE_URL,
        },
      },
    ],
    exports: {},
  };
}

@Injectable()
export class DataStoreService {
  readonly config: AppConfig;
  readonly supabaseAdmin: SupabaseClient<Database> | null;
  readonly supabaseRepo: SupabasePersistenceRepository | null;
  readonly repositories: DomainRepositories;
  private memoryState: LocalDatabaseState;
  private readonly stateFilePath: string | null;

  constructor() {
    this.config = loadConfig();
    this.memoryState = createInitialState(this.config);

    if (this.config.PERSISTENCE_MODE === 'supabase' && !hasLiveSupabaseConfig(this.config)) {
      throw new Error(
        'PERSISTENCE_MODE=supabase requires SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY; refusing to silently fall back to local-memory.',
      );
    }
    if (this.config.PERSISTENCE_MODE === 'supabase') {
      let supabaseUrl: URL;
      try {
        supabaseUrl = new URL(this.config.SUPABASE_URL);
      } catch {
        throw new Error('Invalid SUPABASE_URL: expected an absolute HTTP(S) URL.');
      }
      if (supabaseUrl.protocol !== 'http:' && supabaseUrl.protocol !== 'https:') {
        throw new Error('Invalid SUPABASE_URL: expected an absolute HTTP(S) URL.');
      }
      this.supabaseAdmin = createClient<Database>(
        this.config.SUPABASE_URL,
        this.config.SUPABASE_SECRET_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      this.stateFilePath = null;
    } else {
      this.supabaseAdmin = null;
      this.stateFilePath =
        this.config.NODE_ENV === 'test'
          ? null
          : resolve(process.cwd(), '.local-data/producttruth-state.json');

      if (this.stateFilePath && existsSync(this.stateFilePath)) {
        try {
          const loaded = JSON.parse(readFileSync(this.stateFilePath, 'utf8')) as LocalDatabaseState;
          this.memoryState = { ...createInitialState(this.config), ...loaded };
        } catch {
          throw new Error('Existing local state could not be read. Restore it before startup.');
        }
      } else if (this.stateFilePath) {
        this.persistLocalState();
      }
    }
    this.supabaseRepo = this.supabaseAdmin
      ? new SupabasePersistenceRepository(this.supabaseAdmin, this.config)
      : null;
    this.repositories = this.supabaseRepo?.domain ?? createLocalDomainRepositories(this);
  }

  get isSupabaseMode(): boolean {
    return this.supabaseAdmin !== null;
  }

  createUserScopedSupabaseClient(accessToken: string): SupabaseClient<Database> | null {
    if (!hasLiveSupabaseConfig(this.config)) {
      return null;
    }
    return createClient<Database>(this.config.SUPABASE_URL, this.config.SUPABASE_PUBLISHABLE_KEY, {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  readLocalState(): LocalDatabaseState {
    this.assertLocalMemoryMode();
    if (this.stateFilePath && existsSync(this.stateFilePath)) {
      try {
        const raw = readFileSync(this.stateFilePath, 'utf8');
        this.memoryState = JSON.parse(raw) as LocalDatabaseState;
      } catch {
        throw new Error('Local state unavailable; refusing stale writes.');
      }
    }
    return this.memoryState;
  }

  mutateLocalState<T>(mutator: (state: LocalDatabaseState) => T): T {
    this.assertLocalMemoryMode();
    const state = this.readLocalState();
    const result = mutator(state);
    this.memoryState = state;
    this.persistLocalState();
    return result;
  }

  resetForTests(): void {
    this.assertLocalMemoryMode();
    this.memoryState = createInitialState(this.config);
    this.persistLocalState();
  }

  newId(): string {
    return randomUUID();
  }

  private persistLocalState(): void {
    if (!this.stateFilePath) return;
    mkdirSync(dirname(this.stateFilePath), { recursive: true });
    const temporary = this.stateFilePath + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(this.memoryState, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(temporary, this.stateFilePath);
  }

  private assertLocalMemoryMode(): void {
    if (this.config.PERSISTENCE_MODE === 'supabase') {
      throw new Error(
        'Local-memory state is unavailable in PERSISTENCE_MODE=supabase; refusing silent fallback.',
      );
    }
  }
}

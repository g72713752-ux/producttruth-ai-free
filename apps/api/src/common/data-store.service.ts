import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hasLiveSupabaseConfig, loadConfig, type AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import type { LocalDatabaseState } from './data-store.types';
import { createLocalDomainRepositories, type DomainRepositories } from './repositories';
import { SupabasePersistenceRepository } from './supabase-persistence.repository';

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

    if (this.config.PERSISTENCE_MODE === 'supabase') {
      if (!hasLiveSupabaseConfig(this.config)) {
        throw new Error(
          'PERSISTENCE_MODE=supabase requires SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY; refusing to silently fall back to local-memory.',
        );
      }
      let parsedSupabaseUrl: URL;
      try {
        parsedSupabaseUrl = new URL(this.config.SUPABASE_URL);
      } catch {
        throw new Error(
          `Invalid SUPABASE_URL configured for PERSISTENCE_MODE=supabase: ${this.config.SUPABASE_URL}`,
        );
      }
      if (parsedSupabaseUrl.protocol !== 'https:' && parsedSupabaseUrl.protocol !== 'http:') {
        throw new Error(
          `Unsupported SUPABASE_URL protocol "${parsedSupabaseUrl.protocol}" for PERSISTENCE_MODE=supabase.`,
        );
      }
      this.supabaseAdmin = createClient<Database>(
        this.config.SUPABASE_URL,
        this.config.SUPABASE_SECRET_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      this.supabaseRepo = new SupabasePersistenceRepository(this.supabaseAdmin, this.config);
      this.repositories = this.supabaseRepo.domain;
      this.stateFilePath = null;
    } else {
      this.supabaseAdmin = null;
      this.supabaseRepo = null;
      this.repositories = createLocalDomainRepositories(this);
      this.stateFilePath =
        this.config.NODE_ENV === 'test'
          ? null
          : resolve(process.cwd(), '.local-data/producttruth-state.json');

      if (this.stateFilePath && existsSync(this.stateFilePath)) {
        try {
          const loaded = JSON.parse(readFileSync(this.stateFilePath, 'utf8')) as LocalDatabaseState;
          this.memoryState = { ...createInitialState(this.config), ...loaded };
        } catch {
          this.persistLocalState();
        }
      } else if (this.stateFilePath) {
        this.persistLocalState();
      }
    }
  }

  get isSupabaseMode(): boolean {
    return this.supabaseAdmin !== null;
  }

  requireSupabaseRepo(): SupabasePersistenceRepository {
    if (!this.supabaseRepo) {
      throw new Error(
        `Supabase repository unavailable (PERSISTENCE_MODE=${this.config.PERSISTENCE_MODE}).`,
      );
    }
    return this.supabaseRepo;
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
    if (this.isSupabaseMode) {
      throw new Error(
        'Refusing local-memory state read while PERSISTENCE_MODE=supabase; silent fallback is prohibited.',
      );
    }
    if (this.stateFilePath && existsSync(this.stateFilePath)) {
      try {
        const raw = readFileSync(this.stateFilePath, 'utf8');
        this.memoryState = JSON.parse(raw) as LocalDatabaseState;
      } catch {
        // Fallback to in-memory state if concurrent read collided
      }
    }
    return this.memoryState;
  }

  mutateLocalState<T>(mutator: (state: LocalDatabaseState) => T): T {
    if (this.isSupabaseMode) {
      throw new Error(
        'Refusing local-memory state mutation while PERSISTENCE_MODE=supabase; silent fallback is prohibited.',
      );
    }
    const state = this.readLocalState();
    const result = mutator(state);
    this.memoryState = state;
    this.persistLocalState();
    return result;
  }

  resetForTests(): void {
    if (this.isSupabaseMode) {
      throw new Error(
        'Refusing local-memory resetForTests while PERSISTENCE_MODE=supabase is active.',
      );
    }
    this.memoryState = createInitialState(this.config);
    this.persistLocalState();
  }

  newId(): string {
    return randomUUID();
  }

  private persistLocalState(): void {
    if (!this.stateFilePath) return;
    mkdirSync(dirname(this.stateFilePath), { recursive: true });
    writeFileSync(this.stateFilePath, JSON.stringify(this.memoryState, null, 2), 'utf8');
  }
}

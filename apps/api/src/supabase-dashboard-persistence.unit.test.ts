import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataStoreService } from './common/data-store.service';
import { AdminController } from './admin/admin.controller';
import { JobsController } from './jobs/jobs.controller';
import { ProductsController } from './products/products.controller';
import { BudgetQuotaService } from './scraping/budget-quota.service';

const originalEnv = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function createSupabaseStore(): DataStoreService {
  process.env.NODE_ENV = 'test';
  process.env.PERSISTENCE_MODE = 'supabase';
  process.env.SUPABASE_URL = 'https://example-project.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key';
  return new DataStoreService();
}

describe('Supabase dashboard persistence', () => {
  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  it('loads products through the repository without reading local state', async () => {
    const store = createSupabaseStore();
    const listProducts = vi
      .spyOn(store.repositories.products, 'listProducts')
      .mockResolvedValue([]);
    const controller = new ProductsController(store);

    await expect(
      controller.listProducts({ userId: 'user-id', email: 'user@example.com', role: 'user' }),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(listProducts).toHaveBeenCalledWith('user-id');
  });

  it('loads admin dashboard metrics through the persistence repository', async () => {
    const store = createSupabaseStore();
    const metrics = {
      totalUsers: 2,
      totalJobs: 3,
      completedJobs: 1,
      failedJobs: 0,
      partialJobs: 0,
      marketplaceDistribution: { amazon: 1, flipkart: 1 },
      reviewsCollected: 12,
      reviewsQualified: 10,
      duplicateRate: 0,
      suspiciousRate: 0,
      spendTodayUsd: 0,
      killSwitch: { enabled: false, reason: null },
    };
    const getOverviewMetrics = vi
      .spyOn(store.repositories.admin, 'getOverviewMetrics')
      .mockResolvedValue(metrics);
    const controller = new AdminController(store, null!);

    await expect(controller.getOverview()).resolves.toEqual(metrics);
    expect(getOverviewMetrics).toHaveBeenCalledOnce();
  });

  it('loads the user job list and product metadata through repositories', async () => {
    const store = createSupabaseStore();
    const listUserHistory = vi
      .spyOn(store.repositories.dataLab, 'listUserHistory')
      .mockResolvedValue({ jobs: [], ledger: [] });
    const listProducts = vi
      .spyOn(store.repositories.products, 'listProducts')
      .mockResolvedValue([]);
    const controller = new JobsController(store, null!, null!);

    await expect(
      controller.listMyJobs({ userId: 'user-id', email: 'user@example.com', role: 'user' }),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(listUserHistory).toHaveBeenCalledWith('user-id');
    expect(listProducts).toHaveBeenCalledWith('user-id');
  });

  it('loads quota values through the persistence repository', async () => {
    const store = createSupabaseStore();
    const getQuotaInputs = vi
      .spyOn(store.repositories.budgetQuota, 'getQuotaInputs')
      .mockResolvedValue({
        policy: {
          reviewsPerProduct: 25,
          productsPerDay: 3,
          concurrentJobs: 2,
          dailyReviews: 60,
        },
        usageRow: null,
        activeConcurrentJobs: 1,
        killSwitch: { enabled: false, reason: null },
        budgetLimit: 12,
        globalSpendTodayUsd: 1.25,
      });
    const service = new BudgetQuotaService(store);

    await expect(service.getQuotaSnapshot('user-id')).resolves.toMatchObject({
      policy: { reviewsPerProduct: 25, productsPerDay: 3 },
      usageToday: {
        productsScrapedToday: 0,
        reviewsScrapedToday: 0,
        activeConcurrentJobs: 1,
      },
      globalBudgetUsd: 12,
      globalSpendTodayUsd: 1.25,
    });
    expect(getQuotaInputs).toHaveBeenCalledWith('user-id', expect.any(String));
  });
});

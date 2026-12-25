import { ForbiddenException, Injectable } from '@nestjs/common';
import type { AnalysisMode } from '@producttruth/shared-contracts';
import { DataStoreService } from '../common/data-store.service';

export interface QuotaPolicy {
  reviewsPerProduct: number;
  productsPerDay: number;
  concurrentJobs: number;
  dailyReviews: number;
}

export interface QuotaSnapshot {
  policy: QuotaPolicy;
  usageToday: {
    productsScrapedToday: number;
    reviewsScrapedToday: number;
    activeConcurrentJobs: number;
  };
  globalBudgetUsd: number;
  globalSpendTodayUsd: number;
  killSwitchEnabled: boolean;
  killSwitchReason: string | null;
}

@Injectable()
export class BudgetQuotaService {
  constructor(private readonly store: DataStoreService) {}

  async getQuotaSnapshot(userId: string): Promise<QuotaSnapshot> {
    const today = new Date().toISOString().slice(0, 10);
    const inputs = await this.store.repositories.budgetQuota.getQuotaInputs(userId, today);
    const storedPolicy = inputs.policy;
    const policy: QuotaPolicy = {
      // Review-count limits are retained only as legacy response fields; they are
      // never enforced. Free-tier live collection has no review cap.
      reviewsPerProduct:
        typeof storedPolicy?.reviewsPerProduct === 'number'
          ? storedPolicy.reviewsPerProduct
          : this.store.config.DEFAULT_FREE_REVIEWS_PER_PRODUCT,
      productsPerDay:
        typeof storedPolicy?.productsPerDay === 'number'
          ? storedPolicy.productsPerDay
          : this.store.config.DEFAULT_FREE_PRODUCTS_PER_DAY,
      concurrentJobs:
        typeof storedPolicy?.concurrentJobs === 'number'
          ? storedPolicy.concurrentJobs
          : this.store.config.DEFAULT_FREE_CONCURRENT_JOBS,
      dailyReviews:
        typeof storedPolicy?.dailyReviews === 'number'
          ? storedPolicy.dailyReviews
          : this.store.config.DEFAULT_FREE_DAILY_REVIEWS,
    };

    return {
      policy,
      usageToday: {
        productsScrapedToday: inputs.usageRow?.products_scraped_today ?? 0,
        reviewsScrapedToday: inputs.usageRow?.reviews_scraped_today ?? 0,
        activeConcurrentJobs: inputs.activeConcurrentJobs,
      },
      globalBudgetUsd: inputs.budgetLimit ?? this.store.config.DAILY_GLOBAL_SCRAPE_BUDGET_USD,
      globalSpendTodayUsd: Math.round(inputs.globalSpendTodayUsd * 10000) / 10000,
      killSwitchEnabled: inputs.killSwitch?.enabled ?? false,
      killSwitchReason: inputs.killSwitch?.reason ?? null,
    };
  }

  async assertCanStartAnalysis(params: {
    userId: string;
    mode: AnalysisMode;
    requestedReviewLimit: number;
  }): Promise<void> {
    // Sample mode always remains permitted even if kill switch or budget cap is triggered
    if (params.mode === 'sample') {
      return;
    }

    const snapshot = await this.getQuotaSnapshot(params.userId);

    if (snapshot.killSwitchEnabled) {
      throw new ForbiddenException({
        errorCode: 'SCRAPING_KILL_SWITCH_ACTIVE',
        message: `Live scraping is currently paused by administrators${
          snapshot.killSwitchReason ? `: ${snapshot.killSwitchReason}` : '.'
        } Sample mode remains available.`,
      });
    }

    if (params.mode === 'standard') {
      if (snapshot.globalSpendTodayUsd >= snapshot.globalBudgetUsd) {
        throw new ForbiddenException({
          errorCode: 'GLOBAL_SCRAPE_BUDGET_EXHAUSTED',
          message:
            'Daily global live scraping budget has been reached. Sample dataset analysis remains available.',
        });
      }

      // No free-tier review-count cap: per-product and daily review limits are not enforced.
      void params.requestedReviewLimit;

      if (snapshot.usageToday.productsScrapedToday >= snapshot.policy.productsPerDay) {
        throw new ForbiddenException({
          errorCode: 'QUOTA_DAILY_PRODUCTS_EXCEEDED',
          message: `Daily product scraping limit (${snapshot.policy.productsPerDay}) reached.`,
        });
      }

      if (snapshot.usageToday.activeConcurrentJobs >= snapshot.policy.concurrentJobs) {
        throw new ForbiddenException({
          errorCode: 'QUOTA_CONCURRENT_JOBS_EXCEEDED',
          message: `Maximum concurrent live scraping jobs (${snapshot.policy.concurrentJobs}) already active.`,
        });
      }
    }

    if (params.mode === 'byok') {
      const hasByok = await this.store.repositories.budgetQuota.hasByokCredential(params.userId);
      if (!hasByok) {
        throw new ForbiddenException({
          errorCode: 'BYOK_CREDENTIAL_MISSING',
          message: 'No Apify account credential connected for BYOK mode.',
        });
      }
    }
  }

  async recordLiveUsage(params: {
    userId: string;
    analysisJobId: string;
    provider: string;
    reviewsCount: number;
    estimatedCostUsd: number;
    actualCostUsd?: number | null;
  }): Promise<void> {
    await this.store.repositories.budgetQuota.recordLiveUsage(params);
  }
}

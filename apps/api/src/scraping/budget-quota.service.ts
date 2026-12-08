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

  getQuotaSnapshot(userId: string): QuotaSnapshot {
    const today = new Date().toISOString().slice(0, 10);
    const state = this.store.readLocalState();
    const policy = (state.systemSettings['quotas.free_tier'] as QuotaPolicy | undefined) ?? {
      reviewsPerProduct: this.store.config.DEFAULT_FREE_REVIEWS_PER_PRODUCT,
      productsPerDay: this.store.config.DEFAULT_FREE_PRODUCTS_PER_DAY,
      concurrentJobs: this.store.config.DEFAULT_FREE_CONCURRENT_JOBS,
      dailyReviews: this.store.config.DEFAULT_FREE_DAILY_REVIEWS,
    };

    const usageRow = state.dataLabUsage.find((u) => u.user_id === userId && u.usage_date === today);

    const activeStatuses = new Set([
      'QUEUED',
      'VALIDATING',
      'SCRAPING',
      'INGESTING',
      'NORMALIZING',
      'DEDUPLICATING',
      'ANALYZING',
      'SCORING',
    ]);
    const activeConcurrentJobs = state.analysisJobs.filter(
      (j) => j.user_id === userId && activeStatuses.has(j.status) && j.mode !== 'sample',
    ).length;

    const killSwitch = (state.systemSettings['scraping.kill_switch'] as
      { enabled: boolean; reason: string | null } | undefined) ?? { enabled: false, reason: null };

    const budgetSetting = (state.systemSettings['scraping.daily_global_budget_usd'] as
      { limit: number } | undefined) ?? { limit: this.store.config.DAILY_GLOBAL_SCRAPE_BUDGET_USD };

    const globalSpendTodayUsd = state.usageLedger
      .filter((l) => l.created_at.startsWith(today))
      .reduce((sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0), 0);

    return {
      policy,
      usageToday: {
        productsScrapedToday: usageRow?.products_scraped_today ?? 0,
        reviewsScrapedToday: usageRow?.reviews_scraped_today ?? 0,
        activeConcurrentJobs,
      },
      globalBudgetUsd: budgetSetting.limit,
      globalSpendTodayUsd: Math.round(globalSpendTodayUsd * 10000) / 10000,
      killSwitchEnabled: killSwitch.enabled,
      killSwitchReason: killSwitch.reason,
    };
  }

  assertCanStartAnalysis(params: {
    userId: string;
    mode: AnalysisMode;
    requestedReviewLimit: number;
  }): void {
    // Sample mode always remains permitted even if kill switch or budget cap is triggered
    if (params.mode === 'sample') {
      return;
    }

    const snapshot = this.getQuotaSnapshot(params.userId);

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

      if (params.requestedReviewLimit > snapshot.policy.reviewsPerProduct) {
        throw new ForbiddenException({
          errorCode: 'QUOTA_REVIEWS_PER_PRODUCT_EXCEEDED',
          message: `Requested review limit (${params.requestedReviewLimit}) exceeds free tier limit (${snapshot.policy.reviewsPerProduct}).`,
        });
      }

      if (snapshot.usageToday.productsScrapedToday >= snapshot.policy.productsPerDay) {
        throw new ForbiddenException({
          errorCode: 'QUOTA_DAILY_PRODUCTS_EXCEEDED',
          message: `Daily product scraping limit (${snapshot.policy.productsPerDay}) reached.`,
        });
      }

      if (
        snapshot.usageToday.reviewsScrapedToday + params.requestedReviewLimit >
        snapshot.policy.dailyReviews
      ) {
        throw new ForbiddenException({
          errorCode: 'QUOTA_DAILY_REVIEWS_EXCEEDED',
          message: `Daily review quota (${snapshot.policy.dailyReviews}) would be exceeded.`,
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
      const state = this.store.readLocalState();
      const hasByok = state.apiCredentials.some(
        (c) => c.user_id === params.userId && c.provider === 'apify',
      );
      if (!hasByok) {
        throw new ForbiddenException({
          errorCode: 'BYOK_CREDENTIAL_MISSING',
          message: 'No Apify account credential connected for BYOK mode.',
        });
      }
    }
  }

  recordLiveUsage(params: {
    userId: string;
    analysisJobId: string;
    provider: string;
    reviewsCount: number;
    estimatedCostUsd: number;
    actualCostUsd?: number | null;
  }): void {
    const today = new Date().toISOString().slice(0, 10);
    const now = new Date().toISOString();

    this.store.mutateLocalState((state) => {
      let usage = state.dataLabUsage.find(
        (u) => u.user_id === params.userId && u.usage_date === today,
      );
      if (!usage) {
        usage = {
          id: this.store.newId(),
          user_id: params.userId,
          usage_date: today,
          products_scraped_today: 0,
          reviews_scraped_today: 0,
          active_concurrent_jobs: 0,
          updated_at: now,
        };
        state.dataLabUsage.push(usage);
      }

      usage.products_scraped_today += 1;
      usage.reviews_scraped_today += params.reviewsCount;
      usage.updated_at = now;

      state.usageLedger.push({
        id: this.store.newId(),
        user_id: params.userId,
        analysis_job_id: params.analysisJobId,
        scraping_run_id: null,
        provider: params.provider,
        resource_type: 'scraping_reviews',
        units: params.reviewsCount,
        estimated_cost_usd: params.estimatedCostUsd,
        actual_cost_usd: params.actualCostUsd ?? null,
        currency: 'USD',
        metadata: {},
        created_at: now,
      });
    });
  }
}

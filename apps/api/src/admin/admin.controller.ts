import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AdminGuard, AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';

export const UpdateQuotasSchema = z.object({
  reviewsPerProduct: z.number().int().min(10).max(200),
  productsPerDay: z.number().int().min(1).max(100),
  concurrentJobs: z.number().int().min(1).max(10),
  dailyReviews: z.number().int().min(10).max(2000),
});

export const UpdateSettingsSchema = z.object({
  dailyGlobalBudgetUsd: z.number().min(0).max(10000).optional(),
  providerUpdates: z
    .array(
      z.object({
        providerType: z.enum(['scraping', 'ai']),
        providerName: z.string().min(1),
        enabled: z.boolean(),
      }),
    )
    .optional(),
});

export const KillSwitchSchema = z.object({
  reason: z.string().trim().min(3).max(300).optional(),
});

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AuthGuard, AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'Get operational metrics overview (admin only)' })
  getOverview() {
    const state = this.store.readLocalState();
    const today = new Date().toISOString().slice(0, 10);
    const completed = state.analysisJobs.filter((j) => j.status === 'COMPLETED').length;
    const failed = state.analysisJobs.filter((j) => j.status === 'FAILED').length;
    const partial = state.analysisJobs.filter((j) => j.status === 'PARTIAL').length;

    const totalReviews = state.reviews.length;
    const qualified = state.reviewQualityChecks.filter(
      (q) => q.classification === 'QUALIFIED',
    ).length;
    const duplicates = state.reviewQualityChecks.filter(
      (q) => q.classification === 'DUPLICATE',
    ).length;
    const suspicious = state.reviewQualityChecks.filter(
      (q) => q.classification === 'SUSPICIOUS_PATTERN',
    ).length;

    const marketplaceDistribution = {
      amazon: state.productListings.filter((l) => l.marketplace === 'amazon').length,
      flipkart: state.productListings.filter((l) => l.marketplace === 'flipkart').length,
    };

    const spendTodayUsd = state.usageLedger
      .filter((l) => l.created_at.startsWith(today))
      .reduce((sum, l) => sum + Number(l.actual_cost_usd ?? l.estimated_cost_usd ?? 0), 0);

    return {
      totalUsers: state.profiles.length,
      totalJobs: state.analysisJobs.length,
      completedJobs: completed,
      failedJobs: failed,
      partialJobs: partial,
      marketplaceDistribution,
      reviewsCollected: totalReviews,
      reviewsQualified: qualified,
      duplicateRate: totalReviews > 0 ? Math.round((duplicates / totalReviews) * 1000) / 10 : 0,
      suspiciousRate: totalReviews > 0 ? Math.round((suspicious / totalReviews) * 1000) / 10 : 0,
      spendTodayUsd: Math.round(spendTodayUsd * 10000) / 10000,
      killSwitch: state.systemSettings['scraping.kill_switch'] ?? { enabled: false, reason: null },
    };
  }

  @Get('jobs')
  @ApiOperation({ summary: 'List all analysis jobs metadata without exposing review text' })
  getJobs() {
    const jobs = this.store
      .readLocalState()
      .analysisJobs.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items: jobs, total: jobs.length };
  }

  @Post('jobs/:jobId/retry')
  @ApiOperation({ summary: 'Retry an eligible failed analysis job' })
  async retryJob(@CurrentUser() admin: AuthUserContext, @Param('jobId') jobId: string) {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new NotFoundException({ errorCode: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }

    this.store.mutateLocalState((s) => {
      const target = s.analysisJobs.find((j) => j.id === jobId);
      if (target) {
        target.status = 'QUEUED';
        target.progress = 0;
        target.error_code = null;
        target.error_message = null;
        target.completed_at = null;
      }
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'JOB_RETRY',
        target_type: 'analysis_job',
        target_id: jobId,
        details: {},
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });

    await this.pipelineRunner.enqueueAnalysisJob(jobId);
    return { jobId, status: 'QUEUED' };
  }

  @Post('jobs/:jobId/cancel')
  @ApiOperation({ summary: 'Cancel an active analysis job as administrator' })
  cancelJob(@CurrentUser() admin: AuthUserContext, @Param('jobId') jobId: string) {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new NotFoundException({ errorCode: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }
    this.store.mutateLocalState((s) => {
      const target = s.analysisJobs.find((j) => j.id === jobId);
      if (target) {
        target.status = 'CANCELLED';
        target.completed_at = new Date().toISOString();
      }
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'JOB_CANCEL',
        target_type: 'analysis_job',
        target_id: jobId,
        details: {},
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });
    return { jobId, status: 'CANCELLED' };
  }

  @Get('scraping')
  @ApiOperation({
    summary: 'Inspect scraping jobs, Stagehand browser sessions, runs, and checkpoints',
  })
  getScrapingMetadata() {
    const state = this.store.readLocalState();
    return {
      scrapingJobs: state.scrapingJobs,
      scrapingRuns: state.scrapingRuns,
      browserSessions: state.browserSessions.map((s) => ({
        id: s.id,
        scrapingJobId: s.scraping_job_id,
        browserProvider: s.browser_provider,
        state: s.state,
        startedAt: s.started_at,
        lastActiveAt: s.last_active_at,
        closedAt: s.closed_at,
        failureReason: s.failure_reason,
      })),
      browserRuns: state.browserRuns,
      scrapingPageCheckpoints: state.scrapingPageCheckpoints,
    };
  }

  @Get('providers')
  @ApiOperation({ summary: 'Get configured scraping and AI provider statuses' })
  getProviders() {
    const state = this.store.readLocalState();
    return {
      providers: state.providerConfigs,
      systemSettings: state.systemSettings,
    };
  }

  @Get('usage')
  @ApiOperation({ summary: 'Get usage ledger and daily user Data Lab usage' })
  getUsage() {
    const state = this.store.readLocalState();
    return {
      usageLedger: state.usageLedger,
      dailyUsage: state.dataLabUsage,
    };
  }

  @Get('users')
  @ApiOperation({ summary: 'List registered user profiles and roles (admin only)' })
  getUsers() {
    const state = this.store.readLocalState();
    const users = state.profiles.map((p) => ({
      id: p.id,
      email: p.email,
      fullName: p.full_name,
      roles: state.userRoles.filter((r) => r.user_id === p.id).map((r) => r.role),
      createdAt: p.created_at,
    }));
    return { items: users, total: users.length };
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'List administrative audit logs' })
  getAuditLogs() {
    const items = this.store
      .readLocalState()
      .auditLogs.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items, total: items.length };
  }

  @Get('system-health')
  @ApiOperation({
    summary: 'Get API, Queue, Database, Stagehand browser, and AI provider health snapshot',
  })
  async getSystemHealth() {
    const aiHealth = await this.pipelineRunner.resolveAIProvider().healthCheck();
    const browserHealth = await this.pipelineRunner.getBrowserHealth();
    return {
      api: { healthy: true, persistenceMode: this.store.config.PERSISTENCE_MODE },
      queue: { mode: this.store.config.QUEUE_MODE, healthy: true },
      browser: browserHealth,
      ai: aiHealth,
      checkedAt: new Date().toISOString(),
    };
  }

  @Get('browser-health')
  @ApiOperation({ summary: 'Get Stagehand browser provider and Chromium runtime health' })
  async getBrowserHealth() {
    return this.pipelineRunner.getBrowserHealth();
  }

  @Patch('quotas')
  @ApiOperation({ summary: 'Update free-tier live scraping quota limits' })
  updateQuotas(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateQuotasSchema)) body: z.infer<typeof UpdateQuotasSchema>,
  ) {
    this.store.mutateLocalState((s) => {
      s.systemSettings['quotas.free_tier'] = body;
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'UPDATE_QUOTAS',
        target_type: 'system_settings',
        target_id: 'quotas.free_tier',
        details: body,
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });
    return { updated: true, quotas: body };
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Update global scraping budget or provider enablement' })
  updateSettings(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateSettingsSchema)) body: z.infer<typeof UpdateSettingsSchema>,
  ) {
    this.store.mutateLocalState((s) => {
      if (body.dailyGlobalBudgetUsd !== undefined) {
        s.systemSettings['scraping.daily_global_budget_usd'] = {
          limit: body.dailyGlobalBudgetUsd,
        };
      }
      if (body.providerUpdates) {
        for (const upd of body.providerUpdates) {
          const target = s.providerConfigs.find(
            (p) => p.providerType === upd.providerType && p.providerName === upd.providerName,
          );
          if (target) target.enabled = upd.enabled;
        }
      }
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'UPDATE_SETTINGS',
        target_type: 'system_settings',
        target_id: 'global',
        details: body,
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });

    return { updated: true };
  }

  @Post('scraping/kill-switch')
  @ApiOperation({ summary: 'Activate the global live scraping kill switch' })
  activateKillSwitch(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(KillSwitchSchema)) body: z.infer<typeof KillSwitchSchema>,
  ) {
    const setting = {
      enabled: true,
      reason: body.reason ?? 'Activated by administrator',
    };
    this.store.mutateLocalState((s) => {
      s.systemSettings['scraping.kill_switch'] = setting;
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'ACTIVATE_KILL_SWITCH',
        target_type: 'system_settings',
        target_id: 'scraping.kill_switch',
        details: setting,
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });
    return { killSwitch: setting };
  }

  @Post('scraping/resume')
  @ApiOperation({ summary: 'Deactivate the global live scraping kill switch' })
  resumeScraping(@CurrentUser() admin: AuthUserContext) {
    const setting = { enabled: false, reason: null };
    this.store.mutateLocalState((s) => {
      s.systemSettings['scraping.kill_switch'] = setting;
      s.auditLogs.push({
        id: this.store.newId(),
        actor_user_id: admin.userId,
        action: 'RESUME_SCRAPING',
        target_type: 'system_settings',
        target_id: 'scraping.kill_switch',
        details: setting,
        ip_address: null,
        created_at: new Date().toISOString(),
      });
    });
    return { killSwitch: setting };
  }
}

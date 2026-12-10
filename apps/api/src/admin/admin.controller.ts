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
  async getOverview() {
    return this.store.repositories.admin.getOverviewMetrics();
  }

  @Get('jobs')
  @ApiOperation({ summary: 'List all analysis jobs metadata without exposing review text' })
  async getJobs() {
    const items = await this.store.repositories.admin.listAllJobs();
    return { items, total: items.length };
  }

  @Post('jobs/:jobId/retry')
  @ApiOperation({ summary: 'Retry an eligible failed analysis job' })
  async retryJob(@CurrentUser() admin: AuthUserContext, @Param('jobId') jobId: string) {
    const updated = await this.store.repositories.admin.retryJob(admin.userId, jobId);
    if (!updated) {
      throw new NotFoundException({ errorCode: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }
    await this.pipelineRunner.enqueueAnalysisJob(jobId);
    return { jobId, status: 'QUEUED' };
  }

  @Post('jobs/:jobId/cancel')
  @ApiOperation({ summary: 'Cancel an active analysis job as administrator' })
  async cancelJob(@CurrentUser() admin: AuthUserContext, @Param('jobId') jobId: string) {
    const cancelled = await this.store.repositories.admin.cancelJob(admin.userId, jobId);
    if (!cancelled) {
      throw new NotFoundException({ errorCode: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }
    return { jobId, status: 'CANCELLED' };
  }

  @Get('scraping')
  @ApiOperation({
    summary: 'Inspect scraping jobs, Stagehand browser sessions, runs, and checkpoints',
  })
  async getScrapingMetadata() {
    return this.store.repositories.admin.getScrapingMetadata();
  }

  @Get('providers')
  @ApiOperation({ summary: 'Get configured scraping and AI provider statuses' })
  async getProviders() {
    return this.store.repositories.admin.getProvidersAndSettings();
  }

  @Get('usage')
  @ApiOperation({ summary: 'Get usage ledger and daily user Data Lab usage' })
  async getUsage() {
    return this.store.repositories.admin.getUsageAndDailyQuota();
  }

  @Get('users')
  @ApiOperation({ summary: 'List registered user profiles and roles (admin only)' })
  async getUsers() {
    const items = await this.store.repositories.admin.listUsers();
    return { items, total: items.length };
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'List administrative audit logs' })
  async getAuditLogs() {
    const items = await this.store.repositories.admin.listAuditLogs();
    return { items, total: items.length };
  }

  @Get('system-health')
  @ApiOperation({
    summary: 'Get API, Queue, Database, Stagehand browser, and AI provider health snapshot',
  })
  async getSystemHealth() {
    const aiHealth = await this.pipelineRunner.resolveAIProvider().healthCheck();
    const browserHealth = await this.pipelineRunner.getBrowserHealth();
    const mem0Health = await this.pipelineRunner.getMem0Observability();
    let dbHealthy = true;
    if (this.store.isSupabaseMode) {
      try {
        await this.store.requireSupabaseRepo().ping(2000);
      } catch {
        dbHealthy = false;
      }
    }
    let queueHealthy = true;
    if (this.store.config.QUEUE_MODE === 'bullmq') {
      try {
        await this.pipelineRunner.pingRedis(2000);
      } catch {
        queueHealthy = false;
      }
    }
    return {
      api: { healthy: true, persistenceMode: this.store.config.PERSISTENCE_MODE },
      database: { healthy: dbHealthy, mode: this.store.config.PERSISTENCE_MODE },
      queue: { mode: this.store.config.QUEUE_MODE, healthy: queueHealthy },
      browser: browserHealth,
      ai: aiHealth,
      mem0: mem0Health,
      checkedAt: new Date().toISOString(),
    };
  }

  @Get('mem0-observability')
  @ApiOperation({ summary: 'Read-only Mem0 continuous scraping intelligence status and stats' })
  async getMem0Observability() {
    return this.pipelineRunner.getMem0Observability();
  }

  @Get('browser-health')
  @ApiOperation({ summary: 'Get Stagehand browser provider and Chromium runtime health' })
  async getBrowserHealth() {
    return this.pipelineRunner.getBrowserHealth();
  }

  @Patch('quotas')
  @ApiOperation({ summary: 'Update free-tier live scraping quota limits' })
  async updateQuotas(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateQuotasSchema)) body: z.infer<typeof UpdateQuotasSchema>,
  ) {
    await this.store.repositories.admin.updateQuotas(admin.userId, body);
    return { updated: true, quotas: body };
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Update global scraping budget or provider enablement' })
  async updateSettings(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateSettingsSchema)) body: z.infer<typeof UpdateSettingsSchema>,
  ) {
    await this.store.repositories.admin.updateSettings(admin.userId, body);
    return { updated: true };
  }

  @Post('scraping/kill-switch')
  @ApiOperation({ summary: 'Activate the global live scraping kill switch' })
  async activateKillSwitch(
    @CurrentUser() admin: AuthUserContext,
    @Body(new ZodValidationPipe(KillSwitchSchema)) body: z.infer<typeof KillSwitchSchema>,
  ) {
    const setting = {
      enabled: true,
      reason: body.reason ?? 'Activated by administrator',
    };
    await this.store.repositories.admin.setKillSwitch(admin.userId, setting);
    return { killSwitch: setting };
  }

  @Post('scraping/resume')
  @ApiOperation({ summary: 'Deactivate the global live scraping kill switch' })
  async resumeScraping(@CurrentUser() admin: AuthUserContext) {
    const setting = { enabled: false, reason: null };
    await this.store.repositories.admin.setKillSwitch(admin.userId, setting);
    return { killSwitch: setting };
  }
}

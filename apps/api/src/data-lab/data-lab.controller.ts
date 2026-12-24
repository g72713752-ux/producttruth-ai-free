import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { hasLiveApifyConfig } from '@producttruth/config';
import { MarketplaceResolutionError, MarketplaceResolver } from '@producttruth/scraping-contracts';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';
import { BudgetQuotaService } from '../scraping/budget-quota.service';

export const DataLabScrapeSchema = z.object({
  url: z.string().trim().min(10).max(2048),
  mode: z.enum(['sample', 'standard']).default('sample'),
  reviewLimit: z.number().int().min(10).max(100).default(20),
});

export const ExportDatasetSchema = z.object({
  datasetId: z.string().min(1),
  format: z.enum(['json', 'csv']).default('json'),
});

function resolveRepoFile(relativePath: string): string | null {
  const candidates = [
    resolve(process.cwd(), relativePath),
    resolve(process.cwd(), '../..', relativePath),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const headers = Array.from(
    rows.reduce((set, row) => {
      Object.keys(row).forEach((k) => set.add(k));
      return set;
    }, new Set<string>()),
  );
  const escapeCell = (val: unknown): string => {
    let str = val === null || val === undefined ? '' : String(val);
    // Neutralize spreadsheet formula injection in exported review text/fields.
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCell(row[h])).join(','));
  }
  return lines.join('\n');
}

@ApiTags('data-lab')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('data-lab')
export class DataLabController {
  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Get('quota')
  @ApiOperation({
    summary: 'Get Data Lab free scraping quota, global budget, and Stagehand runtime status',
  })
  async getQuota(@CurrentUser() user: AuthUserContext) {
    const snapshot = await this.budgetQuota.getQuotaSnapshot(user.userId);
    return {
      ...snapshot,
      scrapingProvider: this.store.config.SCRAPING_PROVIDER,
      browserProvider:
        this.store.config.SCRAPING_PROVIDER === 'browser'
          ? this.store.config.BROWSER_PROVIDER
          : this.store.config.SCRAPING_PROVIDER === 'apify'
            ? null
            : this.store.config.STAGEHAND_BROWSER_PROVIDER,
      stagehandEnabled: this.store.config.STAGEHAND_ENABLED,
      apifyConfigured: hasLiveApifyConfig(this.store.config),
      apifyActorServiceUrl:
        this.store.config.SCRAPING_PROVIDER === 'apify'
          ? this.store.config.APIFY_ACTOR_SERVICE_URL
          : null,
    };
  }

  @Get('datasets')
  @ApiOperation({ summary: 'List sample and user-accessible Data Lab datasets' })
  async listDatasets(@CurrentUser() user: AuthUserContext) {
    const datasets = await this.store.repositories.dataLab.listAccessibleDatasets(user.userId);
    return { items: datasets, total: datasets.length };
  }

  @Get('datasets/:id')
  @ApiOperation({ summary: 'Inspect dataset metadata and sample/persisted records' })
  async getDataset(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const dataset = await this.store.repositories.dataLab.getDatasetById(id);
    if (!dataset) {
      throw new NotFoundException({
        errorCode: 'DATASET_NOT_FOUND',
        message: 'Dataset not found.',
      });
    }
    if (!dataset.is_sample && dataset.user_id !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }

    let records: Record<string, unknown>[] = [];
    if (dataset.is_sample && dataset.storage_path) {
      const fullPath = resolveRepoFile(dataset.storage_path);
      if (fullPath) {
        try {
          const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as {
            reviews?: Record<string, unknown>[];
          };
          records = Array.isArray(parsed.reviews) ? parsed.reviews : [];
        } catch {
          records = [];
        }
      }
    } else {
      records = await this.store.repositories.dataLab.listReviewsForDataset(dataset);
    }

    return {
      dataset,
      records,
      csvPreview: toCsv(records.slice(0, 10)),
    };
  }

  @Post('scrape')
  @ApiOperation({ summary: 'Run a Data Lab collection/analysis job (sample, free live, or BYOK)' })
  async triggerDataLabScrape(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(DataLabScrapeSchema)) body: z.infer<typeof DataLabScrapeSchema>,
  ) {
    let resolved;
    try {
      resolved = MarketplaceResolver.resolve(body.url);
    } catch (error) {
      if (error instanceof MarketplaceResolutionError) {
        throw new BadRequestException({ errorCode: error.errorCode, message: error.message });
      }
      throw error;
    }

    await this.budgetQuota.assertCanStartAnalysis({
      userId: user.userId,
      mode: body.mode,
      requestedReviewLimit: body.reviewLimit,
    });

    const { jobId, productId } = await this.store.repositories.dataLab.createScrapeAnalysisJob({
      userId: user.userId,
      marketplace: resolved.marketplace,
      countryCode: resolved.countryCode,
      externalProductId: resolved.externalProductId,
      canonicalUrl: resolved.canonicalUrl,
      currency: resolved.currency,
      mode: body.mode,
      reviewLimit: body.reviewLimit,
    });

    await this.pipelineRunner.enqueueAnalysisJob(jobId);

    return { jobId, productId, status: 'QUEUED', mode: body.mode, resolved };
  }

  @Get('jobs/:id')
  @ApiOperation({ summary: 'Get Data Lab job progress' })
  async getJob(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const job = await this.store.repositories.dataLab.getAnalysisJobById(id);
    if (!job) {
      throw new NotFoundException({ errorCode: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }
    if (job.user_id !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    return job;
  }

  @Get('history')
  @ApiOperation({ summary: 'List Data Lab job and usage history for current user' })
  async getHistory(@CurrentUser() user: AuthUserContext) {
    return this.store.repositories.dataLab.listUserHistory(user.userId);
  }

  @Post('export')
  @ApiOperation({ summary: 'Generate an authorized JSON or CSV export artifact' })
  async createExport(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(ExportDatasetSchema)) body: z.infer<typeof ExportDatasetSchema>,
  ) {
    const { dataset, records } = await this.getDataset(user, body.datasetId);
    const exportId = this.store.newId();
    const isCsv = body.format === 'csv';
    const content = isCsv ? toCsv(records) : JSON.stringify({ dataset, records }, null, 2);
    const filename = `producttruth-${dataset.marketplace}-${dataset.id.slice(0, 8)}.${body.format}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await this.store.repositories.dataLab.saveExportArtifact({
      id: exportId,
      userId: user.userId,
      filename,
      mimeType: isCsv ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      content,
      expiresAt,
      createdAt: new Date().toISOString(),
    });

    return {
      exportId,
      filename,
      format: body.format,
      expiresAt,
      downloadPath: `/api/v1/data-lab/export/${exportId}`,
    };
  }

  @Get('export/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download an authorized Data Lab export' })
  async downloadExport(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const item = await this.store.repositories.dataLab.getExportArtifact(id);
    if (!item) {
      throw new NotFoundException({ errorCode: 'EXPORT_NOT_FOUND', message: 'Export not found.' });
    }
    if (item.userId !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    if (Date.now() > Date.parse(item.expiresAt)) {
      throw new ForbiddenException({
        errorCode: 'EXPORT_EXPIRED',
        message: 'Export download link has expired.',
      });
    }

    res.setHeader('Content-Type', item.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${item.filename}"`);
    res.send(item.content);
  }
}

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
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  isSupportedSampleProduct,
  MarketplaceResolutionError,
  MarketplaceResolver,
} from '@producttruth/scraping-contracts';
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
    const str = val === null || val === undefined ? '' : String(val);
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
  getQuota(@CurrentUser() user: AuthUserContext) {
    const snapshot = this.budgetQuota.getQuotaSnapshot(user.userId);
    return {
      ...snapshot,
      scrapingProvider: this.store.config.SCRAPING_PROVIDER,
      browserProvider:
        this.store.config.SCRAPING_PROVIDER === 'stagehand'
          ? this.store.config.STAGEHAND_BROWSER_PROVIDER
          : this.store.config.BROWSER_PROVIDER,
      browserEnabled:
        this.store.config.SCRAPING_PROVIDER === 'browser' && this.store.config.BROWSER_ENABLED,
      stagehandEnabled:
        this.store.config.SCRAPING_PROVIDER === 'stagehand' && this.store.config.STAGEHAND_ENABLED,
    };
  }

  @Get('datasets')
  @ApiOperation({ summary: 'List sample and user-accessible Data Lab datasets' })
  listDatasets(@CurrentUser() user: AuthUserContext) {
    const datasets = this.store
      .readLocalState()
      .datasets.filter((d) => d.is_sample || d.user_id === user.userId);
    return { items: datasets, total: datasets.length };
  }

  @Get('datasets/:id')
  @ApiOperation({ summary: 'Inspect dataset metadata and sample/persisted records' })
  getDataset(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const dataset = this.store.readLocalState().datasets.find((d) => d.id === id);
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
        const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as {
          reviews?: Record<string, unknown>[];
        };
        records = Array.isArray(parsed.reviews) ? parsed.reviews : [];
      }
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

    if (
      body.mode === 'sample' &&
      !isSupportedSampleProduct({
        marketplace: resolved.marketplace,
        countryCode: resolved.countryCode,
        productExternalId: resolved.externalProductId,
      })
    ) {
      throw new BadRequestException({
        errorCode: 'SAMPLE_PRODUCT_NOT_SUPPORTED',
        message:
          'Sample mode only supports labeled demo products. Choose a sample preset or switch to Live Mode for this URL.',
      });
    }

    this.budgetQuota.assertCanStartAnalysis({
      userId: user.userId,
      mode: body.mode,
      requestedReviewLimit: body.reviewLimit,
    });

    if (body.mode === 'standard') {
      const browser = await this.pipelineRunner.getLiveBrowserAvailability();
      if (!browser.liveAvailable) {
        throw new ServiceUnavailableException({
          errorCode: 'LIVE_BROWSER_UNAVAILABLE',
          message: browser.message,
        });
      }
    }

    const now = new Date().toISOString();
    const { jobId, productId } = this.store.mutateLocalState((state) => {
      let listing = state.productListings.find(
        (l) =>
          l.marketplace === resolved.marketplace &&
          l.country_code === resolved.countryCode &&
          l.external_product_id === resolved.externalProductId,
      );
      let prodId = listing?.product_id;
      if (!listing) {
        prodId = this.store.newId();
        state.products.push({
          id: prodId,
          name: `${resolved.marketplace.toUpperCase()} Data Lab ${resolved.externalProductId}`,
          brand: null,
          category: 'electronics',
          description: null,
          image_url: null,
          created_at: now,
          updated_at: now,
        });
        listing = {
          id: this.store.newId(),
          product_id: prodId,
          marketplace: resolved.marketplace,
          external_product_id: resolved.externalProductId,
          canonical_url: resolved.canonicalUrl,
          country_code: resolved.countryCode,
          currency: resolved.currency,
          last_scraped_at: null,
          created_at: now,
        };
        state.productListings.push(listing);
      }

      const id = this.store.newId();
      state.analysisJobs.push({
        id,
        user_id: user.userId,
        product_listing_id: listing.id,
        status: 'QUEUED',
        progress: 0,
        mode: body.mode,
        requested_review_limit: body.reviewLimit,
        collected_review_count: 0,
        qualified_review_count: 0,
        rejected_review_count: 0,
        error_code: null,
        error_message: null,
        idempotency_key: `datalab-${id}`,
        pipeline_version: 'v1.0.0',
        started_at: null,
        completed_at: null,
        created_at: now,
      });

      return { jobId: id, productId: prodId! };
    });

    await this.pipelineRunner.enqueueAnalysisJob(jobId);

    return { jobId, productId, status: 'QUEUED', mode: body.mode, resolved };
  }

  @Get('jobs/:id')
  @ApiOperation({ summary: 'Get Data Lab job progress' })
  getJob(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === id);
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
  getHistory(@CurrentUser() user: AuthUserContext) {
    const state = this.store.readLocalState();
    const jobs = state.analysisJobs
      .filter((j) => j.user_id === user.userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const ledger = state.usageLedger
      .filter((l) => l.user_id === user.userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { jobs, ledger };
  }

  @Post('export')
  @ApiOperation({ summary: 'Generate an authorized JSON or CSV export artifact' })
  createExport(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(ExportDatasetSchema)) body: z.infer<typeof ExportDatasetSchema>,
  ) {
    const { dataset, records } = this.getDataset(user, body.datasetId);
    const exportId = this.store.newId();
    const isCsv = body.format === 'csv';
    const content = isCsv ? toCsv(records) : JSON.stringify({ dataset, records }, null, 2);
    const filename = `producttruth-${dataset.marketplace}-${dataset.id.slice(0, 8)}.${body.format}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    this.store.mutateLocalState((s) => {
      s.exports[exportId] = {
        id: exportId,
        userId: user.userId,
        filename,
        mimeType: isCsv ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        content,
        expiresAt,
        createdAt: new Date().toISOString(),
      };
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
  downloadExport(
    @CurrentUser() user: AuthUserContext,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const item = this.store.readLocalState().exports[id];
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

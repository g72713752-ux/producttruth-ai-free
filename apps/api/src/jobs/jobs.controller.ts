import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  ServiceUnavailableException,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { interval, map, Observable, takeWhile } from 'rxjs';
import {
  isSupportedSampleProduct,
  MarketplaceResolutionError,
  MarketplaceResolver,
} from '@producttruth/scraping-contracts';
import { AnalyzeProductRequestSchema, type AnalyzeProductRequest } from '@producttruth/validation';
import type { JobStatus } from '@producttruth/shared-contracts';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { sha256Hex } from '../common/crypto';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BudgetQuotaService } from '../scraping/budget-quota.service';
import { isTerminalStatus } from './job-state-machine';
import { PipelineRunnerService } from './pipeline-runner.service';

@ApiTags('jobs')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller()
export class JobsController {
  constructor(
    private readonly store: DataStoreService,
    private readonly budgetQuota: BudgetQuotaService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Post('analyze')
  @ApiOperation({ summary: 'Submit a product URL for ProductTruth analysis' })
  async startAnalysis(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(AnalyzeProductRequestSchema)) body: AnalyzeProductRequest,
  ) {
    let resolved;
    try {
      resolved = MarketplaceResolver.resolve(body.url);
    } catch (error) {
      if (error instanceof MarketplaceResolutionError) {
        throw new BadRequestException({
          errorCode: error.errorCode,
          message: error.message,
        });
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

    const idempotencyKey =
      body.idempotencyKey ??
      sha256Hex(
        `${user.userId}:${resolved.marketplace}:${resolved.countryCode}:${resolved.externalProductId}:${body.mode}:${body.reviewLimit}:${new Date().toISOString().slice(0, 13)}`,
      ).slice(0, 32);

    const existingJob = this.store
      .readLocalState()
      .analysisJobs.find((j) => j.user_id === user.userId && j.idempotency_key === idempotencyKey);

    if (existingJob) {
      const listing = this.store
        .readLocalState()
        .productListings.find((l) => l.id === existingJob.product_listing_id);
      return {
        jobId: existingJob.id,
        status: existingJob.status,
        productId: listing?.product_id ?? null,
        listingId: existingJob.product_listing_id,
        resolved,
        deduplicated: true,
      };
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
    const { jobId, productId, listingId } = this.store.mutateLocalState((state) => {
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
          name: `${resolved.marketplace.toUpperCase()} Product ${resolved.externalProductId}`,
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

      const newJobId = this.store.newId();
      state.analysisJobs.push({
        id: newJobId,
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
        idempotency_key: idempotencyKey,
        pipeline_version: 'v1.0.0',
        started_at: null,
        completed_at: null,
        created_at: now,
      });

      return { jobId: newJobId, productId: prodId!, listingId: listing.id };
    });

    await this.pipelineRunner.enqueueAnalysisJob(jobId);

    return {
      jobId,
      status: 'QUEUED',
      productId,
      listingId,
      resolved,
      deduplicated: false,
    };
  }

  @Get('jobs')
  @ApiOperation({ summary: 'List analysis jobs for the authenticated user' })
  listMyJobs(@CurrentUser() user: AuthUserContext) {
    const state = this.store.readLocalState();
    const jobs = state.analysisJobs
      .filter((j) => j.user_id === user.userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((j) => {
        const listing = state.productListings.find((l) => l.id === j.product_listing_id);
        const product = listing
          ? state.products.find((p) => p.id === listing.product_id)
          : undefined;
        return {
          ...j,
          productId: product?.id ?? null,
          productName: product?.name ?? null,
          marketplace: listing?.marketplace ?? null,
          externalProductId: listing?.external_product_id ?? null,
        };
      });

    return { items: jobs, total: jobs.length };
  }

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Get analysis job progress and metadata' })
  getJob(@CurrentUser() user: AuthUserContext, @Param('jobId') jobId: string) {
    const state = this.store.readLocalState();
    const job = state.analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new NotFoundException({
        errorCode: 'JOB_NOT_FOUND',
        message: 'Analysis job not found.',
      });
    }
    if (job.user_id !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({
        errorCode: 'JOB_ACCESS_DENIED',
        message: 'You do not have access to this analysis job.',
      });
    }

    const listing = state.productListings.find((l) => l.id === job.product_listing_id);
    const product = listing ? state.products.find((p) => p.id === listing.product_id) : undefined;

    return {
      ...job,
      productId: product?.id ?? null,
      productName: product?.name ?? null,
      marketplace: listing?.marketplace ?? null,
      externalProductId: listing?.external_product_id ?? null,
      canonicalUrl: listing?.canonical_url ?? null,
    };
  }

  @Sse('jobs/:jobId/stream')
  @ApiOperation({ summary: 'Server-sent events stream for analysis job progress' })
  streamJob(
    @CurrentUser() user: AuthUserContext,
    @Param('jobId') jobId: string,
  ): Observable<{ data: unknown }> {
    const job = this.getJob(user, jobId);
    if (isTerminalStatus(job.status as JobStatus)) {
      return new Observable((subscriber) => {
        subscriber.next({ data: job });
        subscriber.complete();
      });
    }

    return interval(500).pipe(
      map(() => this.getJob(user, jobId)),
      takeWhile((snapshot) => !isTerminalStatus(snapshot.status as JobStatus), true),
      map((snapshot) => ({ data: snapshot })),
    );
  }

  @Post('jobs/:jobId/cancel')
  @ApiOperation({ summary: 'Cancel an active analysis job' })
  cancelJob(@CurrentUser() user: AuthUserContext, @Param('jobId') jobId: string) {
    const job = this.store.readLocalState().analysisJobs.find((j) => j.id === jobId);
    if (!job) {
      throw new NotFoundException({
        errorCode: 'JOB_NOT_FOUND',
        message: 'Analysis job not found.',
      });
    }
    if (job.user_id !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({
        errorCode: 'JOB_ACCESS_DENIED',
        message: 'You do not have permission to cancel this job.',
      });
    }
    if (isTerminalStatus(job.status as JobStatus)) {
      return { jobId, status: job.status, cancelled: false };
    }

    const updated = this.store.mutateLocalState((state) => {
      const target = state.analysisJobs.find((j) => j.id === jobId);
      if (target) {
        target.status = 'CANCELLED';
        target.completed_at = new Date().toISOString();
      }
      return target;
    });

    return { jobId, status: updated?.status ?? 'CANCELLED', cancelled: true };
  }
}

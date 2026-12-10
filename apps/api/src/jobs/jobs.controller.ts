import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { from, interval, map, Observable, switchMap, takeWhile } from 'rxjs';
import { MarketplaceResolutionError, MarketplaceResolver } from '@producttruth/scraping-contracts';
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

    const idempotencyKey =
      body.idempotencyKey ??
      sha256Hex(
        `${user.userId}:${resolved.marketplace}:${resolved.countryCode}:${resolved.externalProductId}:${body.mode}:${body.reviewLimit}:${new Date().toISOString().slice(0, 13)}`,
      ).slice(0, 32);

    if (this.store.isSupabaseMode) {
      const repo = this.store.requireSupabaseRepo();
      const existingJob = await repo.findAnalysisJobByIdempotency(user.userId, idempotencyKey);
      if (existingJob) {
        const listing = await repo.getProductListing(existingJob.product_listing_id);
        return {
          jobId: existingJob.id,
          status: existingJob.status,
          productId: listing?.product_id ?? null,
          listingId: existingJob.product_listing_id,
          resolved,
          deduplicated: true,
        };
      }

      await this.budgetQuota.assertCanStartAnalysis({
        userId: user.userId,
        mode: body.mode,
        requestedReviewLimit: body.reviewLimit,
      });

      const now = new Date().toISOString();
      const provisionalProductId = this.store.newId();
      const provisionalListingId = this.store.newId();
      const { product, listing } = await repo.upsertProductAndListing({
        product: {
          id: provisionalProductId,
          name: `${resolved.marketplace.toUpperCase()} Product ${resolved.externalProductId}`,
          brand: null,
          category: 'electronics',
          description: null,
          image_url: null,
          created_at: now,
          updated_at: now,
        },
        listing: {
          id: provisionalListingId,
          product_id: provisionalProductId,
          marketplace: resolved.marketplace,
          external_product_id: resolved.externalProductId,
          canonical_url: resolved.canonicalUrl,
          country_code: resolved.countryCode,
          currency: resolved.currency,
          last_scraped_at: null,
          created_at: now,
        },
      });

      const jobRow = await repo.createAnalysisJob({
        id: this.store.newId(),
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

      try {
        await this.pipelineRunner.enqueueAnalysisJob(jobRow.id);
      } catch (err) {
        await repo.updateAnalysisJob(jobRow.id, {
          status: 'FAILED',
          error_code: 'QUEUE_ENQUEUE_FAILED',
          error_message: err instanceof Error ? err.message : String(err),
          completed_at: new Date().toISOString(),
        });
        throw err;
      }

      return {
        jobId: jobRow.id,
        status: 'QUEUED',
        productId: product.id,
        listingId: listing.id,
        resolved,
        deduplicated: false,
      };
    }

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

    await this.budgetQuota.assertCanStartAnalysis({
      userId: user.userId,
      mode: body.mode,
      requestedReviewLimit: body.reviewLimit,
    });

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
  async listMyJobs(@CurrentUser() user: AuthUserContext) {
    if (this.store.isSupabaseMode) {
      const repo = this.store.requireSupabaseRepo();
      const jobs = await repo.listAnalysisJobsForUser(user.userId);
      const items = await Promise.all(
        jobs.map(async (j) => {
          const listing = await repo.getProductListing(j.product_listing_id);
          const product = listing ? await repo.getProduct(listing.product_id) : null;
          return {
            ...j,
            productId: product?.id ?? null,
            productName: product?.name ?? null,
            marketplace: listing?.marketplace ?? null,
            externalProductId: listing?.external_product_id ?? null,
          };
        }),
      );
      return { items, total: items.length };
    }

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
  async getJob(@CurrentUser() user: AuthUserContext, @Param('jobId') jobId: string) {
    if (this.store.isSupabaseMode) {
      const repo = this.store.requireSupabaseRepo();
      const job = await repo.getAnalysisJob(jobId);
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
      const listing = await repo.getProductListing(job.product_listing_id);
      const product = listing ? await repo.getProduct(listing.product_id) : null;
      return {
        ...job,
        productId: product?.id ?? null,
        productName: product?.name ?? null,
        marketplace: listing?.marketplace ?? null,
        externalProductId: listing?.external_product_id ?? null,
        canonicalUrl: listing?.canonical_url ?? null,
      };
    }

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
    return from(this.getJob(user, jobId)).pipe(
      switchMap((initial) => {
        if (isTerminalStatus(initial.status as JobStatus)) {
          return new Observable<{ data: unknown }>((subscriber) => {
            subscriber.next({ data: initial });
            subscriber.complete();
          });
        }

        return interval(500).pipe(
          switchMap(() => from(this.getJob(user, jobId))),
          takeWhile((snapshot) => !isTerminalStatus(snapshot.status as JobStatus), true),
          map((snapshot) => ({ data: snapshot })),
        );
      }),
    );
  }

  @Post('jobs/:jobId/cancel')
  @ApiOperation({ summary: 'Cancel an active analysis job' })
  async cancelJob(@CurrentUser() user: AuthUserContext, @Param('jobId') jobId: string) {
    if (this.store.isSupabaseMode) {
      const repo = this.store.requireSupabaseRepo();
      const job = await repo.getAnalysisJob(jobId);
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
      await repo.updateAnalysisJob(jobId, {
        status: 'CANCELLED',
        completed_at: new Date().toISOString(),
      });
      return { jobId, status: 'CANCELLED', cancelled: true };
    }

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

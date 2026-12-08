import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApifyWebhookHandler } from '@producttruth/scraping-contracts';
import type { Json } from '@producttruth/database-types';
import { DataStoreService } from '../common/data-store.service';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Post('apify')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Receive verified asynchronous Apify Actor lifecycle webhooks' })
  async handleApifyWebhook(
    @Headers('x-apify-webhook-secret') secretHeader: string | undefined,
    @Headers('x-apify-signature') hmacHeader: string | undefined,
    @Body() body: unknown,
  ) {
    const expectedSecret = this.store.config.APIFY_WEBHOOK_SECRET;
    if (
      !ApifyWebhookHandler.verifySignature({
        providedSecretHeader: secretHeader,
        expectedSecret,
        rawBody: JSON.stringify(body ?? {}),
        hmacHeader,
      })
    ) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_WEBHOOK_SECRET',
        message: 'Apify webhook signature verification failed.',
      });
    }

    let parsed;
    try {
      parsed = ApifyWebhookHandler.parseAndValidate(body);
    } catch {
      throw new BadRequestException({
        errorCode: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Malformed or unsupported Apify webhook payload.',
      });
    }

    const eventId = `${parsed.eventType}:${parsed.eventData.actorRunId}`;
    const state = this.store.readLocalState();
    const alreadyProcessed = state.webhookEvents.find(
      (e) => e.provider === 'apify' && e.event_id === eventId,
    );

    if (alreadyProcessed) {
      return {
        accepted: true,
        deduplicated: true,
        eventId,
      };
    }

    const persistedRun = state.scrapingRuns.find(
      (r) => r.provider === 'apify' && r.actor_run_id === parsed.eventData.actorRunId,
    );

    if (!persistedRun || persistedRun.actor_id !== parsed.eventData.actorId) {
      this.store.mutateLocalState((s) => {
        s.webhookEvents.push({
          id: this.store.newId(),
          provider: 'apify',
          event_id: eventId,
          event_type: parsed.eventType,
          actor_run_id: parsed.eventData.actorRunId,
          payload: parsed as unknown as Json,
          signature_valid: true,
          processed: false,
          processed_at: null,
          error_message: 'No matching persisted scraping run or actor mismatch',
          received_at: new Date().toISOString(),
        });
      });

      throw new BadRequestException({
        errorCode: 'UNKNOWN_SCRAPING_RUN',
        message: 'Webhook run ID does not match a persisted scraping run.',
      });
    }

    const now = new Date().toISOString();
    const scrapingJob = state.scrapingJobs.find((sj) => sj.id === persistedRun.scraping_job_id);

    this.store.mutateLocalState((s) => {
      const runRow = s.scrapingRuns.find((r) => r.id === persistedRun.id);
      if (runRow) {
        runRow.actor_status = parsed.resource.status;
        runRow.dataset_id = parsed.resource.defaultDatasetId ?? runRow.dataset_id;
        runRow.finished_at = parsed.resource.finishedAt ?? now;
        if (typeof parsed.resource.usageTotalUsd === 'number') {
          runRow.actual_cost = parsed.resource.usageTotalUsd;
        }
      }

      s.webhookEvents.push({
        id: this.store.newId(),
        provider: 'apify',
        event_id: eventId,
        event_type: parsed.eventType,
        actor_run_id: parsed.eventData.actorRunId,
        payload: parsed as unknown as Json,
        signature_valid: true,
        processed: true,
        processed_at: now,
        error_message: null,
        received_at: now,
      });
    });

    if (scrapingJob && parsed.eventType === 'ACTOR.RUN.SUCCEEDED') {
      await this.pipelineRunner.enqueueAnalysisJob(scrapingJob.analysis_job_id);
    }

    return {
      accepted: true,
      deduplicated: false,
      eventId,
    };
  }
}

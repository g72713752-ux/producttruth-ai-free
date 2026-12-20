import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  loadConfig,
  hasLiveBrowserConfig,
  hasLiveStagehandConfig,
  hasLiveSupabaseConfig,
} from '@producttruth/config';
import { pingWorkerRedis } from '@producttruth/worker';
import { DataStoreService } from '../common/data-store.service';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Combined service and local Chromium browser readiness summary' })
  getHealthSummary() {
    const config = loadConfig();
    return {
      status: 'ok',
      service: 'api',
      persistenceMode: config.PERSISTENCE_MODE,
      queueMode: config.QUEUE_MODE,
      scrapingProvider: config.SCRAPING_PROVIDER,
      browserProvider:
        config.SCRAPING_PROVIDER === 'stagehand'
          ? config.STAGEHAND_BROWSER_PROVIDER
          : config.BROWSER_PROVIDER,
      browserEnabled: config.BROWSER_ENABLED,
      browserConfigured: hasLiveBrowserConfig(config),
      stagehandEnabled: config.SCRAPING_PROVIDER === 'stagehand' && config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
      aiProvider: config.AI_PROVIDER,
      supabaseConfigured: hasLiveSupabaseConfig(config),
      timestamp: new Date().toISOString(),
    };
  }

  @Get('browser')
  @ApiOperation({ summary: 'Check whether local Chromium is ready for live collection' })
  async getBrowserAvailability() {
    return this.pipelineRunner.getLiveBrowserAvailability();
  }

  @Get('live')
  @ApiOperation({ summary: 'Liveness probe' })
  getLiveness() {
    return {
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe' })
  async getReadiness() {
    const config = this.store.config;
    let redisError: string | null = null;
    let supabaseError: string | null = null;
    let redisReady = true;
    let supabaseReady = true;

    if (config.QUEUE_MODE === 'bullmq') {
      try {
        await pingWorkerRedis(config.REDIS_URL, 1000);
      } catch (error) {
        redisReady = false;
        redisError = error instanceof Error ? error.message : String(error);
      }
    }

    if (config.PERSISTENCE_MODE === 'supabase') {
      try {
        await this.store.supabaseRepo?.ping(1000);
      } catch (error) {
        supabaseReady = false;
        supabaseError = error instanceof Error ? error.message : String(error);
      }
    }

    const details = {
      status: redisReady && supabaseReady ? 'ready' : 'degraded',
      redisReady,
      supabaseReady,
      ...(redisError ? { redisError } : {}),
      ...(supabaseError ? { supabaseError } : {}),
    };

    if (!redisReady || !supabaseReady) {
      throw new ServiceUnavailableException({
        errorCode: 'INFRASTRUCTURE_DEGRADED',
        message: 'One or more required infrastructure dependencies are unavailable.',
        details,
      });
    }

    return {
      status: details.status,
      service: 'api',
      persistenceMode: config.PERSISTENCE_MODE,
      queueMode: config.QUEUE_MODE,
      scrapingProvider: config.SCRAPING_PROVIDER,
      browserProvider:
        config.SCRAPING_PROVIDER === 'stagehand'
          ? config.STAGEHAND_BROWSER_PROVIDER
          : config.BROWSER_PROVIDER,
      browserEnabled: config.BROWSER_ENABLED,
      browserConfigured: hasLiveBrowserConfig(config),
      stagehandEnabled: config.SCRAPING_PROVIDER === 'stagehand' && config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
      aiProvider: config.AI_PROVIDER,
      supabaseConfigured: hasLiveSupabaseConfig(config),
      redisReady,
      supabaseReady,
      timestamp: new Date().toISOString(),
    };
  }
}

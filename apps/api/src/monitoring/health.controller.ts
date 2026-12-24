import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  loadConfig,
  hasLiveApifyConfig,
  hasLiveBrowserConfig,
  hasLiveScrapingConfig,
  hasLiveStagehandConfig,
  hasLiveSupabaseConfig,
} from '@producttruth/config';
import { pingWorkerRedis } from '@producttruth/worker/runtime';
import { DataStoreService } from '../common/data-store.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly store: DataStoreService) {}

  @Get()
  @ApiOperation({ summary: 'Combined service and Stagehand browser readiness summary' })
  getHealthSummary() {
    const config = loadConfig();
    return {
      status: 'ok',
      service: 'api',
      persistenceMode: config.PERSISTENCE_MODE,
      queueMode: config.QUEUE_MODE,
      scrapingProvider: config.SCRAPING_PROVIDER,
      browserProvider:
        config.SCRAPING_PROVIDER === 'browser'
          ? config.BROWSER_PROVIDER
          : config.SCRAPING_PROVIDER === 'apify'
            ? null
            : config.STAGEHAND_BROWSER_PROVIDER,
      stagehandEnabled: config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
      browserConfigured: hasLiveBrowserConfig(config),
      apifyConfigured: hasLiveApifyConfig(config),
      apifyActorServiceUrl:
        config.SCRAPING_PROVIDER === 'apify' ? config.APIFY_ACTOR_SERVICE_URL : null,
      liveScrapingConfigured: hasLiveScrapingConfig(config),
      aiProvider: config.AI_PROVIDER,
      supabaseConfigured: hasLiveSupabaseConfig(config),
      timestamp: new Date().toISOString(),
    };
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
        config.SCRAPING_PROVIDER === 'browser'
          ? config.BROWSER_PROVIDER
          : config.SCRAPING_PROVIDER === 'apify'
            ? null
            : config.STAGEHAND_BROWSER_PROVIDER,
      stagehandEnabled: config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
      browserConfigured: hasLiveBrowserConfig(config),
      apifyConfigured: hasLiveApifyConfig(config),
      apifyActorServiceUrl:
        config.SCRAPING_PROVIDER === 'apify' ? config.APIFY_ACTOR_SERVICE_URL : null,
      liveScrapingConfigured: hasLiveScrapingConfig(config),
      aiProvider: config.AI_PROVIDER,
      supabaseConfigured: hasLiveSupabaseConfig(config),
      redisReady,
      supabaseReady,
      timestamp: new Date().toISOString(),
    };
  }
}

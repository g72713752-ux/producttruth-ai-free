import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { loadConfig, hasLiveStagehandConfig, hasLiveSupabaseConfig } from '@producttruth/config';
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
  @ApiOperation({ summary: 'Combined service and Stagehand browser readiness summary' })
  getHealthSummary() {
    const config = loadConfig();
    return {
      status: 'ok',
      service: 'api',
      persistenceMode: config.PERSISTENCE_MODE,
      queueMode: config.QUEUE_MODE,
      scrapingProvider: config.SCRAPING_PROVIDER,
      browserProvider: config.STAGEHAND_BROWSER_PROVIDER,
      stagehandEnabled: config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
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
  @ApiOperation({ summary: 'Readiness probe verifying configured Supabase and Redis dependencies' })
  async getReadiness() {
    const config = this.store.config;
    const checks: {
      supabaseReady: boolean | null;
      redisReady: boolean | null;
      errors: string[];
    } = {
      supabaseReady: config.PERSISTENCE_MODE === 'supabase' ? false : null,
      redisReady: config.QUEUE_MODE === 'bullmq' ? false : null,
      errors: [],
    };

    if (config.PERSISTENCE_MODE === 'supabase') {
      try {
        await this.store.requireSupabaseRepo().ping();
        checks.supabaseReady = true;
      } catch (err) {
        checks.errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    if (config.QUEUE_MODE === 'bullmq') {
      try {
        await this.pipelineRunner.pingRedis(1500);
        checks.redisReady = true;
      } catch (err) {
        checks.errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    if (checks.errors.length > 0) {
      throw new ServiceUnavailableException({
        errorCode: 'INFRASTRUCTURE_DEGRADED',
        message: 'Configured infrastructure dependency is unavailable.',
        details: {
          status: 'degraded',
          service: 'api',
          persistenceMode: config.PERSISTENCE_MODE,
          queueMode: config.QUEUE_MODE,
          supabaseReady: checks.supabaseReady,
          redisReady: checks.redisReady,
          errors: checks.errors,
          timestamp: new Date().toISOString(),
        },
      });
    }

    return {
      status: 'ready',
      service: 'api',
      persistenceMode: config.PERSISTENCE_MODE,
      queueMode: config.QUEUE_MODE,
      scrapingProvider: config.SCRAPING_PROVIDER,
      browserProvider: config.STAGEHAND_BROWSER_PROVIDER,
      stagehandEnabled: config.STAGEHAND_ENABLED,
      stagehandConfigured: hasLiveStagehandConfig(config),
      aiProvider: config.AI_PROVIDER,
      supabaseConfigured: hasLiveSupabaseConfig(config),
      supabaseReady: checks.supabaseReady,
      redisReady: checks.redisReady,
      timestamp: new Date().toISOString(),
    };
  }
}

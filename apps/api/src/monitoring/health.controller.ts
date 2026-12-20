import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { loadConfig, hasLiveStagehandConfig, hasLiveSupabaseConfig } from '@producttruth/config';

@ApiTags('health')
@Controller('health')
export class HealthController {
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
  @ApiOperation({ summary: 'Readiness probe' })
  getReadiness() {
    const config = loadConfig();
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
      timestamp: new Date().toISOString(),
    };
  }
}

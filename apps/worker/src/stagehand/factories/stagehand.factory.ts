import { Stagehand, type StagehandBrowser } from '@browserbasehq/stagehand';
import { buildStagehandModelConfig } from '../config/model.config.js';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';

export class StagehandFactory {
  static async createStagehand(
    browser: StagehandBrowser,
    config: StagehandRuntimeConfig,
  ): Promise<Stagehand> {
    const model = buildStagehandModelConfig(config);
    return Stagehand.create({
      browser,
      ...(model ? { model } : {}),
      selfHeal: true,
      domSettleTimeoutMs: 2500,
      cache: true,
      logging: {
        level: 'warn',
        format: 'json',
      },
    });
  }
}

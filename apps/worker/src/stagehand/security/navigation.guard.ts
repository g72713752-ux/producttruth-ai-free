import type { Page } from '@browserbasehq/stagehand';
import { UrlGuard, type UrlValidationOptions } from './url.guard.js';

export class NavigationGuard {
  static async safeGoto(
    page: Page,
    targetUrl: string,
    options: { timeoutMs: number } & UrlValidationOptions,
  ) {
    const validated = UrlGuard.validateNavigationTarget(targetUrl, {
      allowedFixtureOrigin: options.allowedFixtureOrigin,
    });

    const response = await page.goto(validated.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: options.timeoutMs,
    });

    const landedUrl = await page.url();
    UrlGuard.validateNavigationTarget(landedUrl, {
      allowedFixtureOrigin: options.allowedFixtureOrigin,
    });

    return {
      response,
      landedUrl,
      statusCode: response ? response.status() : null,
    };
  }
}

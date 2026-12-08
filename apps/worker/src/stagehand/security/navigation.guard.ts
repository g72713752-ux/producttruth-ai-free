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

    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = await Promise.race([
      page
        .goto(validated.toString(), {
          waitUntil: 'domcontentloaded',
          timeout: options.timeoutMs,
        })
        .finally(() => {
          if (timer) clearTimeout(timer);
        }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Navigation timed out after ${options.timeoutMs}ms`);
          err.name = 'TimeoutError';
          reject(err);
        }, options.timeoutMs);
      }),
    ]);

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

import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonPagination {
  static async findNextPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const nextHref = await context.page.evaluate((selector) => {
      const el = document.querySelector(selector) as HTMLAnchorElement | null;
      if (!el || el.getAttribute('aria-disabled') === 'true') {
        return null;
      }
      return el.href || null;
    }, AMAZON_SELECTORS.nextPageLink);

    if (nextHref) {
      try {
        const validated = UrlGuard.validateNavigationTarget(nextHref, {
          allowedFixtureOrigin: context.allowedFixtureOrigin,
        });
        return validated.toString();
      } catch {
        return null;
      }
    }

    // Level 2 fallback: use Stagehand observe() to locate a next-page link if DOM selector missed it
    if (context.allowStagehandFallback) {
      const observed = await context.stagehand.observe(
        'find the next page pagination link for customer reviews',
        { page: context.page, timeout: context.pageTimeoutMs },
      );
      if (observed.data && observed.data.length > 0) {
        const firstAction = observed.data[0]!;
        const fallbackHref = await context.page.evaluate((sel) => {
          const anchor = document.querySelector(sel) as HTMLAnchorElement | null;
          return anchor?.href ?? null;
        }, firstAction.selector);
        if (fallbackHref) {
          try {
            return UrlGuard.validateNavigationTarget(fallbackHref, {
              allowedFixtureOrigin: context.allowedFixtureOrigin,
            }).toString();
          } catch {
            return null;
          }
        }
      }
    }

    return null;
  }
}

import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

export class FlipkartPagination {
  static async findNextPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const nextHref = await context.page.evaluate((selector) => {
      const links = Array.from(document.querySelectorAll(selector)) as HTMLAnchorElement[];
      const nextAnchor =
        links.find((a) => /next/i.test(a.textContent ?? '') || a.getAttribute('rel') === 'next') ??
        links[links.length - 1];
      if (!nextAnchor || nextAnchor.getAttribute('aria-disabled') === 'true') {
        return null;
      }
      return nextAnchor.href || null;
    }, FLIPKART_SELECTORS.nextPageLink);

    if (nextHref) {
      try {
        return UrlGuard.validateNavigationTarget(nextHref, {
          allowedFixtureOrigin: context.allowedFixtureOrigin,
        }).toString();
      } catch {
        return null;
      }
    }

    if (context.allowStagehandFallback) {
      const observed = await context.stagehand.observe(
        'find the next page button or link for customer reviews',
        { page: context.page, timeout: context.pageTimeoutMs },
      );
      if (observed.data && observed.data.length > 0) {
        const fallbackHref = await context.page.evaluate((sel) => {
          const anchor = document.querySelector(sel) as HTMLAnchorElement | null;
          return anchor?.href ?? null;
        }, observed.data[0]!.selector);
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

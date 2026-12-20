import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonPagination {
  static async findNextPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const nextHref = await context.page.evaluate((selector) => {
      const el = document.querySelector(selector) as HTMLAnchorElement | null;
      if (el && el.getAttribute('aria-disabled') !== 'true' && el.href) {
        return el.href;
      }

      // Level 2 DOM heuristic fallback for pagination anchors matching product reviews next page
      const fallback = Array.from(document.querySelectorAll('a[href]')).find((a) => {
        const anchor = a as HTMLAnchorElement;
        if (anchor.getAttribute('aria-disabled') === 'true') return false;
        const txt = (anchor.textContent ?? '').trim();
        const aria = anchor.getAttribute('aria-label') ?? '';
        const rel = anchor.getAttribute('rel') ?? '';
        return (
          rel === 'next' ||
          /next\s*page/i.test(aria) ||
          (/^next/i.test(txt) && anchor.href.includes('product-reviews'))
        );
      }) as HTMLAnchorElement | undefined;
      return fallback?.href ?? null;
    }, AMAZON_SELECTORS.nextPageLink);

    if (!nextHref) {
      return null;
    }

    try {
      return UrlGuard.validateNavigationTarget(nextHref, {
        allowedFixtureOrigin: context.allowedFixtureOrigin,
      }).toString();
    } catch {
      return null;
    }
  }
}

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
      if (nextAnchor && nextAnchor.getAttribute('aria-disabled') !== 'true' && nextAnchor.href) {
        return nextAnchor.href;
      }

      const heuristic = Array.from(document.querySelectorAll('a[href]')).find((a) => {
        const anchor = a as HTMLAnchorElement;
        if (anchor.getAttribute('aria-disabled') === 'true') return false;
        const txt = (anchor.textContent ?? '').trim();
        const rel = anchor.getAttribute('rel') ?? '';
        return (rel === 'next' || /^next$/i.test(txt)) && anchor.href.includes('product-reviews');
      }) as HTMLAnchorElement | undefined;
      return heuristic?.href ?? null;
    }, FLIPKART_SELECTORS.nextPageLink);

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

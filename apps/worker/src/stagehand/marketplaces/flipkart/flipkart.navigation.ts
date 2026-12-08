import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

export class FlipkartNavigation {
  static async discoverReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const href = await context.page.evaluate((selector) => {
      const link = document.querySelector(selector) as HTMLAnchorElement | null;
      return link?.href ?? null;
    }, FLIPKART_SELECTORS.allReviewsLink);

    let target = href;
    if (!target) {
      try {
        const current = new URL(context.currentUrl);
        if (current.pathname.includes('/p/')) {
          current.pathname = current.pathname.replace('/p/', '/product-reviews/');
          target = current.toString();
        }
      } catch {
        return null;
      }
    }

    if (!target) {
      return null;
    }

    try {
      return UrlGuard.validateNavigationTarget(target, {
        allowedFixtureOrigin: context.allowedFixtureOrigin,
      }).toString();
    } catch {
      return null;
    }
  }
}

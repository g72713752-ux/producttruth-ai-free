import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

export class FlipkartNavigation {
  static async discoverReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const href = await context.page.evaluate((selector) => {
      const link = document.querySelector(selector) as HTMLAnchorElement | null;
      return link?.href ?? null;
    }, FLIPKART_SELECTORS.allReviewsLink);

    if (!href) {
      return null;
    }

    try {
      return UrlGuard.validateNavigationTarget(href, {
        allowedFixtureOrigin: context.allowedFixtureOrigin,
      }).toString();
    } catch {
      return null;
    }
  }
}

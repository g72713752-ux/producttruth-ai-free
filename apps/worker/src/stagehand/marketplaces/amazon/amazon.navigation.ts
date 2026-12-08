import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonNavigation {
  static async discoverReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const href = await context.page.evaluate((selector) => {
      const link = document.querySelector(selector) as HTMLAnchorElement | null;
      return link?.href ?? null;
    }, AMAZON_SELECTORS.seeAllReviewsLink);

    if (!href) {
      return null;
    }

    try {
      const validated = UrlGuard.validateNavigationTarget(href, {
        allowedFixtureOrigin: context.allowedFixtureOrigin,
      });
      return validated.toString();
    } catch {
      return null;
    }
  }
}

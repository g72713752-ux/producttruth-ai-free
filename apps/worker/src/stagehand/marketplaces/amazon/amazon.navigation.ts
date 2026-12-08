import type { BrowserExtractionContext } from '../adapter.interface.js';
import { UrlGuard } from '../../security/url.guard.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonNavigation {
  static async discoverReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    const href = await context.page.evaluate(
      ({ seeAllSelector, asin }) => {
        const footLink = document.querySelector(seeAllSelector) as HTMLAnchorElement | null;
        if (footLink?.href) return footLink.href;

        // Only follow dedicated /product-reviews/ links belonging to this exact ASIN
        const sameAsinLink = Array.from(
          document.querySelectorAll('a[href*="/product-reviews/"]'),
        ).find((a) => (a as HTMLAnchorElement).href.includes(`/product-reviews/${asin}`)) as
          HTMLAnchorElement | undefined;
        return sameAsinLink?.href ?? null;
      },
      {
        seeAllSelector: AMAZON_SELECTORS.seeAllReviewsLink,
        asin: context.resolved.externalProductId,
      },
    );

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

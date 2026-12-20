import type { Page } from '@browserbasehq/stagehand';
import { PageAccessDetector } from '../../security/page.access-detector.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonPageDetector {
  static async detect(page: Page, httpStatus?: number | null) {
    const signals = await page.evaluate((selectors) => {
      const hasReviewCards = document.querySelectorAll(selectors.reviewCard).length > 0;
      const hasProductSummary = Boolean(document.querySelector(selectors.productTitle));
      const hasEmptyReviewsMarker = Boolean(document.querySelector(selectors.emptyReviewsMarker));
      return {
        url: window.location.href,
        title: document.title ?? '',
        bodyText: (document.body?.innerText ?? '').slice(0, 4000),
        hasReviewCards,
        hasProductSummary,
        hasEmptyReviewsMarker,
      };
    }, AMAZON_SELECTORS);

    return PageAccessDetector.classify({ ...signals, httpStatus });
  }
}

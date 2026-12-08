import type { Page } from '@browserbasehq/stagehand';
import { PageAccessDetector } from '../../security/page.access-detector.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonPageDetector {
  static async detect(page: Page, httpStatus?: number | null) {
    const signals = await page.evaluate((selectors) => {
      const hasReviewCards = document.querySelectorAll(selectors.reviewCard).length > 0;
      const hasProductSummary = Boolean(document.querySelector(selectors.productTitle));
      const medleyText = document.querySelector('#reviewsMedley')?.textContent ?? '';
      const bodyText = (document.body?.innerText ?? '').slice(0, 6000);
      const hasEmptyReviewsMarker =
        Boolean(document.querySelector(selectors.emptyReviewsMarker)) ||
        (!hasReviewCards &&
          (/\bthere are 0 customer reviews\b/i.test(medleyText) ||
            /\bthere are 0 customer reviews\b/i.test(bodyText) ||
            /\bno customer reviews\b/i.test(medleyText)));
      return {
        url: window.location.href,
        title: document.title ?? '',
        bodyText: bodyText.slice(0, 4000),
        hasReviewCards,
        hasProductSummary,
        hasEmptyReviewsMarker,
      };
    }, AMAZON_SELECTORS);

    return PageAccessDetector.classify({ ...signals, httpStatus });
  }
}

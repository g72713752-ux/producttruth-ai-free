import type { Page } from '@browserbasehq/stagehand';
import { PageAccessDetector } from '../../security/page.access-detector.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

export class FlipkartPageDetector {
  static async detect(page: Page, httpStatus?: number | null) {
    // Poll briefly up to 4s for live Flipkart React hydration on /product-reviews/ pages
    const currentUrl = await page.url();
    if (!currentUrl.startsWith('http://127.0.0.1') && currentUrl.includes('/product-reviews/')) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const ready = await page.evaluate((selectors) => {
          if (document.querySelectorAll(selectors.reviewCard).length > 0) return true;
          if (document.querySelector(selectors.emptyReviewsMarker)) return true;
          const body = document.body?.innerText ?? '';
          if (
            /Sign in to continue|verify you are human|0 ratings?\s+and\s+0 reviews?|be the first to review|no reviews yet|just a quick repair needed/i.test(
              body,
            )
          ) {
            return true;
          }
          const hasVerified = /^(Verified Purchase|Certified Buyer)$/im.test(body);
          const hasHydratedCard = /Helpful for \d+/i.test(body) || /^[1-5]\.\d$/m.test(body);
          return hasVerified && hasHydratedCard;
        }, FLIPKART_SELECTORS);
        if (ready) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    const signals = await page.evaluate((selectors) => {
      const legacyCards = document.querySelectorAll(selectors.reviewCard).length;
      const verifiedBadges = Array.from(document.querySelectorAll('*')).filter(
        (el) =>
          el.childElementCount === 0 &&
          /^(Verified Purchase|Certified Buyer)$/i.test((el.textContent ?? '').trim()),
      ).length;
      const hasReviewCards = legacyCards > 0 || verifiedBadges > 0;
      const hasProductSummary = Boolean(document.querySelector(selectors.productTitle));
      const bodyText = (document.body?.innerText ?? '').slice(0, 4000);
      const hasEmptyReviewsMarker =
        Boolean(document.querySelector(selectors.emptyReviewsMarker)) ||
        (!hasReviewCards &&
          (/\b0\s+ratings?\s+and\s+0\s+reviews?\b/i.test(bodyText) ||
            /\bbe the first to review\b/i.test(bodyText) ||
            /\bno reviews yet\b/i.test(bodyText)));
      return {
        url: window.location.href,
        title: document.title ?? '',
        bodyText,
        hasReviewCards,
        hasProductSummary,
        hasEmptyReviewsMarker,
      };
    }, FLIPKART_SELECTORS);

    return PageAccessDetector.classify({ ...signals, httpStatus });
  }
}

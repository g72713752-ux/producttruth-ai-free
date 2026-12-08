export type MarketplacePageType =
  | 'PRODUCT_PAGE'
  | 'REVIEW_PAGE'
  | 'LOGIN_REQUIRED'
  | 'CONSENT_REQUIRED'
  | 'CAPTCHA'
  | 'ACCESS_DENIED'
  | 'RATE_LIMITED'
  | 'ERROR_PAGE'
  | 'EMPTY_RESULTS'
  | 'UNSUPPORTED_PAGE'
  | 'UNKNOWN';

export interface PageAccessSignals {
  url: string;
  title: string;
  bodyText: string;
  httpStatus?: number | null;
  hasReviewCards?: boolean;
  hasProductSummary?: boolean;
  hasEmptyReviewsMarker?: boolean;
}

export class PageAccessDetector {
  static classify(signals: PageAccessSignals): {
    pageType: MarketplacePageType;
    blocked: boolean;
    reason?: string;
  } {
    const lowerUrl = signals.url.toLowerCase();
    const lowerTitle = signals.title.toLowerCase();
    const lowerBody = signals.bodyText.toLowerCase();

    if (signals.httpStatus === 429 || lowerBody.includes('too many requests')) {
      return {
        pageType: 'RATE_LIMITED',
        blocked: true,
        reason: 'Marketplace returned HTTP 429 or rate-limit warning.',
      };
    }

    if (
      lowerBody.includes('enter the characters you see below') ||
      lowerBody.includes("sorry, we just need to make sure you're not a robot") ||
      lowerBody.includes('type the characters you see in this image') ||
      lowerTitle.includes('robot check') ||
      lowerBody.includes('verify you are human') ||
      lowerBody.includes('recaptcha') ||
      lowerBody.includes('cf-turnstile')
    ) {
      return {
        pageType: 'CAPTCHA',
        blocked: true,
        reason: 'CAPTCHA or anti-bot verification challenge detected.',
      };
    }

    if (
      signals.httpStatus === 403 ||
      lowerTitle.includes('access denied') ||
      lowerBody.includes('access to this page has been denied') ||
      lowerBody.includes('you are blocked')
    ) {
      return {
        pageType: 'ACCESS_DENIED',
        blocked: true,
        reason: 'Marketplace denied automated access (403 / Access Denied).',
      };
    }

    if (
      lowerUrl.includes('/ap/signin') ||
      lowerUrl.includes('/account/login') ||
      (lowerBody.includes('sign in to continue') && !signals.hasReviewCards)
    ) {
      return {
        pageType: 'LOGIN_REQUIRED',
        blocked: true,
        reason: 'Marketplace requires authentication to view this page.',
      };
    }

    if (
      lowerBody.includes('cookie preferences') &&
      lowerBody.includes('accept cookies') &&
      !signals.hasReviewCards &&
      !signals.hasProductSummary
    ) {
      return {
        pageType: 'CONSENT_REQUIRED',
        blocked: true,
        reason: 'Cookie/privacy consent gate requires confirmation.',
      };
    }

    if (
      (signals.httpStatus && signals.httpStatus >= 500) ||
      signals.httpStatus === 404 ||
      lowerTitle.includes('page not found') ||
      lowerBody.includes('looking for something?')
    ) {
      return {
        pageType: 'ERROR_PAGE',
        blocked: false,
        reason: `Marketplace returned error page (status ${signals.httpStatus ?? 'unknown'}).`,
      };
    }

    if (signals.hasEmptyReviewsMarker && !signals.hasReviewCards) {
      return { pageType: 'EMPTY_RESULTS', blocked: false };
    }

    if (
      signals.hasReviewCards ||
      lowerUrl.includes('product-reviews') ||
      lowerUrl.includes('product-reviews')
    ) {
      return { pageType: 'REVIEW_PAGE', blocked: false };
    }

    if (signals.hasProductSummary) {
      return { pageType: 'PRODUCT_PAGE', blocked: false };
    }

    return { pageType: 'UNKNOWN', blocked: false };
  }
}

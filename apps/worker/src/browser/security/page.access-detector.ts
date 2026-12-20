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

export interface PageClassificationResult {
  pageType: MarketplacePageType;
  blocked: boolean;
  reason?: string;
  evidence: string[];
  title: string;
  url: string;
  httpStatus: number | null;
}

export class PageAccessDetector {
  static classify(signals: PageAccessSignals): PageClassificationResult {
    const lowerUrl = signals.url.toLowerCase();
    const lowerTitle = signals.title.toLowerCase();
    const lowerBody = signals.bodyText.toLowerCase();
    const httpStatus = signals.httpStatus ?? null;

    if (httpStatus === 429 || lowerBody.includes('too many requests')) {
      const evidence = [
        ...(httpStatus === 429 ? ['http_status=429'] : []),
        ...(lowerBody.includes('too many requests') ? ['body_marker="too many requests"'] : []),
      ];
      return {
        pageType: 'RATE_LIMITED',
        blocked: true,
        reason: 'Marketplace returned HTTP 429 or rate-limit warning.',
        evidence,
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    const captchaMarkers = [
      'enter the characters you see below',
      "sorry, we just need to make sure you're not a robot",
      'type the characters you see in this image',
      'verify you are human',
      'recaptcha',
      'cf-turnstile',
    ];
    const matchedCaptcha = captchaMarkers.filter((m) => lowerBody.includes(m));
    if (lowerTitle.includes('robot check')) matchedCaptcha.push('title="robot check"');

    if (matchedCaptcha.length > 0) {
      return {
        pageType: 'CAPTCHA',
        blocked: true,
        reason: 'CAPTCHA or anti-bot verification challenge detected.',
        evidence: matchedCaptcha.map((m) => `captcha_marker:${m}`),
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    const deniedMarkers = [
      ...(httpStatus === 403 ? ['http_status=403'] : []),
      ...(lowerTitle.includes('access denied') ? ['title="access denied"'] : []),
      ...(lowerBody.includes('access to this page has been denied')
        ? ['body="access to this page has been denied"']
        : []),
      ...(lowerBody.includes('you are blocked') ? ['body="you are blocked"'] : []),
    ];
    if (deniedMarkers.length > 0) {
      return {
        pageType: 'ACCESS_DENIED',
        blocked: true,
        reason: 'Marketplace denied automated access (403 / Access Denied).',
        evidence: deniedMarkers,
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    if (
      lowerUrl.includes('/ap/signin') ||
      lowerUrl.includes('/account/login') ||
      (lowerBody.includes('sign in to continue') && !signals.hasReviewCards)
    ) {
      const evidence = [
        ...(lowerUrl.includes('/ap/signin') ? ['url_path="/ap/signin"'] : []),
        ...(lowerUrl.includes('/account/login') ? ['url_path="/account/login"'] : []),
        ...(lowerBody.includes('sign in to continue') ? ['body="sign in to continue"'] : []),
      ];
      return {
        pageType: 'LOGIN_REQUIRED',
        blocked: true,
        reason: 'Marketplace requires authentication to view this page.',
        evidence,
        title: signals.title,
        url: signals.url,
        httpStatus,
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
        evidence: ['body="cookie preferences"', 'body="accept cookies"'],
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    if (
      (httpStatus !== null && httpStatus >= 500) ||
      httpStatus === 404 ||
      lowerTitle.includes('page not found') ||
      lowerBody.includes('looking for something?') ||
      lowerBody.includes('just a quick repair needed')
    ) {
      return {
        pageType: 'ERROR_PAGE',
        blocked: false,
        reason: `Marketplace returned error page (status ${httpStatus ?? 'unknown'}).`,
        evidence: [
          ...(httpStatus !== null ? [`http_status=${httpStatus}`] : []),
          ...(lowerTitle.includes('page not found') ? ['title="page not found"'] : []),
          ...(lowerBody.includes('looking for something?')
            ? ['body="looking for something?"']
            : []),
          ...(lowerBody.includes('just a quick repair needed')
            ? ['body="just a quick repair needed"']
            : []),
        ],
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    if (signals.hasEmptyReviewsMarker && !signals.hasReviewCards) {
      return {
        pageType: 'EMPTY_RESULTS',
        blocked: false,
        evidence: ['empty_reviews_marker=true', 'has_review_cards=false'],
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    if (signals.hasReviewCards || lowerUrl.includes('product-reviews')) {
      return {
        pageType: 'REVIEW_PAGE',
        blocked: false,
        evidence: [
          ...(signals.hasReviewCards ? ['dom_review_cards=true'] : []),
          ...(lowerUrl.includes('product-reviews') ? ['url_path="product-reviews"'] : []),
        ],
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    if (signals.hasProductSummary) {
      return {
        pageType: 'PRODUCT_PAGE',
        blocked: false,
        evidence: ['dom_product_summary=true'],
        title: signals.title,
        url: signals.url,
        httpStatus,
      };
    }

    return {
      pageType: 'UNKNOWN',
      blocked: false,
      evidence: ['no_recognized_product_review_or_block_markers'],
      title: signals.title,
      url: signals.url,
      httpStatus,
    };
  }
}

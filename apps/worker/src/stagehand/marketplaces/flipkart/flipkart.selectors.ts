export const FLIPKART_SELECTORS_VERSION = 'flipkart-dom-v1.0.0';

export const FLIPKART_SELECTORS = {
  productTitle: 'h1.VU-ZEz, span.B_NuCI, [data-testid="fk-product-title"], h1',
  brand: '.mEh187, [data-testid="fk-product-brand"]',
  averageRating: '.XQDdHH, [data-testid="fk-average-rating"]',
  totalRatings: '.Wphh3N, [data-testid="fk-total-ratings"]',
  allReviewsLink: 'a[href*="/product-reviews/"], [data-testid="fk-all-reviews-link"]',
  reviewCard: 'div.col.EPCmJX, div._27M-vq, [data-testid="fk-review-card"]',
  reviewTitle: 'p.z9E0IG, p._2-N8zT, [data-testid="fk-review-title"]',
  reviewBody: 'div.ZmyHeo, div.t-ZTKy, [data-testid="fk-review-body"]',
  reviewRating: 'div.XQDdHH, div._3LWZlK, [data-testid="fk-review-rating"]',
  reviewDate: 'p._2NsDsF, [data-testid="fk-review-date"]',
  verifiedPurchase: 'p.MztJPv, [data-testid="fk-certified-buyer"]',
  helpfulVotes: 'span.tl9Z09, [data-testid="fk-helpful-votes"]',
  nextPageLink: 'a._9QVEpD, a[rel="next"], [data-testid="fk-next-page"]',
  emptyReviewsMarker: '[data-testid="fk-no-reviews"], .no-reviews-found',
} as const;

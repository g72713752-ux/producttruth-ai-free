export const AMAZON_SELECTORS_VERSION = 'amazon-dom-v1.0.0';

export const AMAZON_SELECTORS = {
  productTitle: '#productTitle, [data-testid="product-title"], h1#title',
  brand: '#bylineInfo, [data-testid="product-brand"]',
  averageRating: '[data-hook="rating-out-of-text"], #acrPopover',
  totalRatings: '#acrCustomerReviewText, [data-hook="total-review-count"]',
  seeAllReviewsLink: '[data-hook="see-all-reviews-link-foot"]',
  reviewCard: '[data-hook="review"], div[id^="customer_review-"]',
  reviewTitle: '[data-hook="review-title"], [data-hook="reviewTitle"], a.review-title',
  reviewBody:
    '[data-hook="review-body"], [data-hook="reviewRichContentContainer"], [data-hook="reviewText"], span.review-text-content',
  reviewRating:
    '[data-hook="review-star-rating"], [data-hook="cmps-review-star-rating"], i.review-rating',
  reviewDate: '[data-hook="review-date"]',
  verifiedPurchase: '[data-hook="avp-badge"]',
  helpfulVotes: '[data-hook="helpful-vote-statement"]',
  variant: '[data-hook="format-strip"]',
  nextPageLink: 'ul.a-pagination li.a-last a, a[aria-label="Next page"]',
  emptyReviewsMarker: '[data-hook="no-reviews-section"], #cm_cr-review_list .no-reviews',
} as const;

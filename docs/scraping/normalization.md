# Review Normalization & Quality Engine

- `AmazonReviewNormalizer`, `FlipkartReviewNormalizer`, and `GenericReviewNormalizer` map raw marketplace fields to `NormalizedReview`. Legacy fixture mappings (`reviewId`, `rating`, `title`, `text`, `reviewDate`, `verifiedPurchase`, `helpfulVotes`, `variant`, `sourceUrl`) remain supported unchanged.
- Invalid ratings, malformed dates, missing text/title, missing provenance, error items, and product identity mismatches are rejected with explicit `RejectionReasonCode` values while preserving raw payloads.
- `ReviewQualityEngine` classifies records into `QUALIFIED`, `LOW_INFORMATION`, `DUPLICATE`, `INVALID`, `SUSPICIOUS_PATTERN`, or `UNCERTAIN`.

## Apify Actor Field Mappings

### Flipkart (`MgqDrxBkXJGDF4P7I`)

| Actor field                                                | Normalized field                            |
| ---------------------------------------------------------- | ------------------------------------------- |
| `review_id`                                                | `reviewId`                                  |
| `rating`                                                   | `rating` (scale 5)                          |
| `title`                                                    | `title`                                     |
| `review_text`                                              | `text`                                      |
| `date` (`Apr, 2023`, relative strings like `3 months ago`) | `reviewDate` (ISO)                          |
| `verified_purchase`                                        | `verifiedPurchase`                          |
| `helpful_count` / numeric or string helpful counts         | `helpfulVotes`                              |
| `product_variant` / `product_attributes`                   | `variant`                                   |
| `review_url` / `url`                                       | `sourceUrl`                                 |
| `product_id` / `page_product_id`                           | identity check against canonical product ID |

### Amazon (`R8WeJwLuzLZ6g4Bkk`)

| Actor field                                                                                                        | Normalized field                      |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `reviewId`                                                                                                         | `reviewId`                            |
| `ratingScore`                                                                                                      | `rating` (scale 5)                    |
| `reviewTitle`                                                                                                      | `title`                               |
| `reviewDescription`                                                                                                | `text`                                |
| `date` / `reviewedIn` (ISO or localized review-date text)                                                          | `reviewDate` (ISO)                    |
| `isVerified`                                                                                                       | `verifiedPurchase`                    |
| `reviewReaction` (`42 people found this helpful`, `One person found this helpful`, `No people found this helpful`) | `helpfulVotes`                        |
| `variant` / `variantAttributes`                                                                                    | `variant`                             |
| `reviewUrl` / `reviewCategoryUrl`                                                                                  | `sourceUrl`                           |
| `productAsin`, `productOriginalAsin`, `variantAsin`, `product.asin`                                                | identity check against canonical ASIN |

## Dates

- ISO timestamps/dates pass through as ISO.
- Flipkart strings such as `Apr, 2023`, `12 Apr, 2024`, and relative values like `3 months ago` are normalized to UTC ISO dates.
- Amazon `reviewedIn` text (for example `Reviewed in India on 12 January 2025`) is parsed when the actor has no ISO `date`.
- Unparseable dates are rejected with `INVALID_DATE`.

## Error Items & Identity

- Actor error items (`error` + `errorDescription`) are rejected with `MALFORMED_RECORD` (and `MISSING_CONTENT`) and never become reviews; the pipeline emits `PARTIAL` with an explicit message (for Amazon sign-in gates: `AMAZON_SIGN_IN_REQUIRED`).
- Identity candidates are normalized case-insensitively. Flipkart reviews can match either `page_product_id` or `product_id` to the canonical pid; Amazon reviews can match `productAsin`, `productOriginalAsin`, `variantAsin`, or nested `product.asin`. Records whose candidate IDs conflict with the listing are rejected with `IDENTITY_MISMATCH`.

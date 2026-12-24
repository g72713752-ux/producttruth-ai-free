# Apify Actor Qualification Checklist

Before activating `APIFY_AMAZON_ACTOR_ID` or `APIFY_FLIPKART_ACTOR_ID` in staging or production (including local actor clone upgrades):

1. Inspect Actor documentation and current input/output JSON schemas.
2. Verify supported marketplace country domains (`amazon.in`, `amazon.com`, `flipkart.com`) and canonical URL handling.
3. Run controlled test execution (`maxReviews=10` or `results_wanted=5`) against the actor service and confirm output fields map accurately in `AmazonReviewNormalizer` / `FlipkartReviewNormalizer`:
   - Flipkart clone: `review_id`, `rating`, `title`, `review_text`, `date`, `verified_purchase`, `helpful_count`, `product_variant`, `review_url`/`url`, `product_name`, `product_id`, `page_product_id`.
   - Amazon clone: `reviewId`, `ratingScore`, `reviewTitle`, `reviewDescription`, `date` (or `reviewedIn`), `isVerified`, `reviewReaction`, `variant`/`variantAttributes`, `reviewUrl`, `productAsin`/`productOriginalAsin`/`productAsin`.
4. Verify identity handling for Flipkart (`page_product_id`/`product_id` vs canonical pid) and Amazon redirected/variant ASINs; mismatched records must be rejected with `IDENTITY_MISMATCH`.
5. Verify error items (`{ error, errorDescription, input, url }`) are rejected without review synthesis and surface as `PARTIAL` with a clear job message.
6. For Amazon, confirm the sign-in gate behavior. Logged-out runs may return `no_results_found` with a sign-in message; configure `AMAZON_COOKIE` on the actor service for authenticated review rows. Never treat the error item as a review.
7. Verify provider telemetry: `scraping_jobs.provider = apify`, `scraping_runs.provider = apify`, `raw_dataset_files.provider = apify`, `actor_id` equals the configured actor ID, costs are `0 USD`, and no browser session/run/checkpoint rows are created.
8. Verify health checks via `GET /health` and `GET /api/actors`, and record the tested Actor version/ID in `provider_configs` (admin providers endpoint includes an `apify` entry).

_Current local status (2026-12-24): local Apify actor service HTTP API is qualified for the Flipkart clone with live review extraction. Amazon live review extraction is qualified for error-item/sign-in-gate handling and returns `PARTIAL` with a clear message unless `AMAZON_COOKIE` is configured on the actor service. No Apify cloud token is required for the local path._

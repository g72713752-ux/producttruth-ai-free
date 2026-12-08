# Apify Actor Qualification Checklist

Before activating any `APIFY_AMAZON_ACTOR_ID` or `APIFY_FLIPKART_ACTOR_ID` in staging or production:

1. Inspect Actor documentation and current input/output JSON schemas.
2. Verify supported marketplace country domains (`amazon.in`, `amazon.com`, `flipkart.com`).
3. Run controlled test execution (`maxReviews=10`) and confirm `reviewId`, `rating`, `title`, `text`, and `reviewDate` fields map accurately in `AmazonReviewNormalizer` / `FlipkartReviewNormalizer`.
4. Verify pagination via `ApifyDatasetReader` and webhook delivery to `POST /api/v1/webhooks/apify`.
5. Record the tested Actor version in `provider_configs`.

_Current local status: Live Actor qualification is `BLOCKED` until `APIFY_API_TOKEN` and Actor IDs are provided._

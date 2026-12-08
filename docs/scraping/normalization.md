# Review Normalization & Quality Engine

- `AmazonReviewNormalizer`, `FlipkartReviewNormalizer`, and `GenericReviewNormalizer` map raw marketplace fields to `NormalizedReview`.
- Invalid ratings, malformed dates, missing text/title, missing provenance, and product identity mismatches are rejected with explicit `RejectionReasonCode` values while preserving raw payloads.
- `ReviewQualityEngine` classifies records into `QUALIFIED`, `LOW_INFORMATION`, `DUPLICATE`, `INVALID`, `SUSPICIOUS_PATTERN`, or `UNCERTAIN`.

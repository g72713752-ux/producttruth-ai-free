# Stagehand Three-Stage Extraction Design

## 1. Extraction Pipeline (`ThreeStageExtractionStrategy`)

1. **Stage A (Deterministic DOM Selectors)**:
   - Evaluates exact marketplace selectors (`AmazonReviewExtractor`, `FlipkartReviewExtractor`) in the browser page.
   - Validates every record through `ExtractionValidator` (Zod schema) and binds evidence hashes (`computeEvidenceHash`) against rendered DOM text.
   - Zero LLM token cost when structured cards match cleanly.
2. **Stage B (Bounded Stagehand Fallback — Optional)**:
   - Triggered ONLY when DOM extraction returns 0 reviews AND `allowStagehandFallback` is true (`STAGEHAND_MODEL_NAME` + `STAGEHAND_MODEL_API_KEY` configured).
   - First runs `stagehand.observe(...)`; if no interactive elements exist, fails with `UNSUPPORTED_PAGE_STRUCTURE`.
   - Next runs `stagehand.extract(..., StagehandExtractReviewsSchema, ...)` and filters records through **exact source evidence verification** against rendered page text lines so ungrounded claims are rejected.
3. **Fail Closed Without LLM**:
   - If selectors break and no Stagehand fallback model is configured, fails with `UNSUPPORTED_PAGE_STRUCTURE` instead of fabricating reviews.

## 2. Pagination & Checkpointing

- `ExtractionOrchestrator` extracts product identity once, discovers the dedicated reviews URL when starting on a product page, and iterates up to `STAGEHAND_MAX_PAGES_PER_JOB` and `maxReviews`.
- Page fingerprints (`computePageFingerprint`) hash normalized review snippets when present so duplicate `?page=N` loops terminate immediately.
- Each completed page emits a `PageCheckpoint` recorded into `scraping_page_checkpoints`.

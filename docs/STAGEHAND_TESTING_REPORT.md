# Stagehand Testing & Verification Report

## Honest Verification Scope

All automated browser verification executed locally against the deterministic Chromium HTTP fixture server (`startFixtureHtmlServer`) and NestJS in-process API tests. Live third-party marketplace scraping (`amazon.in` / `flipkart.com` over public internet) was **not** claimed as `LIVE_VERIFIED` in automated CI because external marketplace bot protection and HTML changes cannot be deterministically asserted offline (`RUN_LIVE_STAGEHAND_TESTS=false`).

## Test Suites Covering Stagehand

1. **Unit Tests (`apps/worker/src/stagehand/tests/stagehand.unit.test.ts`)**:
   - SSRF private IP / `file://` / unallowlisted host rejection in `UrlGuard`.
   - External redirect blocking in `RedirectGuard`.
   - `PageAccessDetector` classification for CAPTCHA, login, consent, rate limit, and review pages.
   - `ExtractionValidator` schema and out-of-bounds rating rejection.
   - `BrowserResourceManager` slot accounting and `StagehandMetricsCollector` aggregation.
   - Amazon and Flipkart product identity resolution.
2. **Chromium Fixture Integration (`apps/worker/src/stagehand/tests/stagehand-browser.int.test.ts`)**:
   - Real local Chromium multi-page Amazon & Flipkart review extraction with checkpoints and evidence hashes.
   - Zero leaked Chromium slots (`resourceManager.activeCount === 0`) after each run.
   - Clean `BLOCKED` stop on CAPTCHA & consent walls.
   - Clean 0-review `EMPTY` handling without fabricating data.
3. **Failure Injection (`apps/worker/src/stagehand/tests/stagehand-failure.int.test.ts` & `apps/api/src/failure-injection.int.test.ts`)**:
   - Full NestJS API -> `PipelineRunnerService` -> Stagehand Chromium -> Normalization -> Truth Score persistence -> `admin/scraping` session/checkpoint audit check.
   - SSRF pre-launch rejection, broken-selector fail-closed behavior without LLM fallback, repeated-page loop termination via review-content `pageFingerprint`, missing `CHROME_EXECUTABLE_PATH` fail-loud check, missing `BROWSERBASE_API_KEY` refusal of silent fallback, and concurrency timeout enforcement.
4. **Live TokenRouter Intelligence AI Verification (`scripts/verify-live-ai.mjs`)**:
   - Verified end-to-end against real `https://api.tokenrouter.com/v1` API.

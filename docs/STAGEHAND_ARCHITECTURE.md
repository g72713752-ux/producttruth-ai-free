# Stagehand V4 Architecture in ProductTruth AI

## 1. Overview

ProductTruth AI replaces legacy Apify actor scraping with `@browserbasehq/stagehand` (`4.5.0`) embedded cleanly inside `apps/worker/src/stagehand/` and exposed via the `@producttruth/worker/stagehand` entrypoint. All browser collection implements the existing `ScrapingProvider` contract from `@producttruth/scraping-contracts`, leaving downstream normalization, duplicate detection, AI intelligence, and deterministic Truth Score `v1.0.0` calculation untouched.

## 2. Module Layout (`apps/worker/src/stagehand/`)

- `config/`: Runtime config builder (`stagehand.config.ts`), local Chromium discovery (`browser.config.ts`), and decoupled Stagehand LLM routing including the `ClientLLM` adapter (`model.config.ts`).
- `factories/`: `BrowserFactory` (`localBrowser.launch` / `browserbase.launch`), `StagehandFactory` (`Stagehand.create`), and `ExtractionFactory`.
- `lifecycle/`: `BrowserResourceManager` (concurrency semaphore & memory snapshot), `BrowserSessionManager` (state machine + session registry), `BrowserCleanupManager` (guaranteed `stagehand.close()` then `browser.close()`), and `BrowserHealthManager`.
- `security/`: `UrlGuard` (allowlist & SSRF IP block), `NavigationGuard`, `RedirectGuard`, `OutboundRequestPolicy` (`DomainPolicy`), and `PageAccessDetector`.
- `extraction/`: `ThreeStageExtractionStrategy` (Stage A deterministic DOM selectors -> Stage B optional `observe()` + `extract()` with Zod -> Stage C evidence verification & `ExtractionValidator`), `ExtractionOrchestrator` (pagination, loop detection, checkpointing, fail-closed block handling), and `extraction.fingerprint.ts`.
- `marketplaces/`: `AmazonBrowserAdapter` and `FlipkartBrowserAdapter` implementing `MarketplaceBrowserAdapter`.
- `providers/`: `StagehandBrowserScrapingProvider` and `startFixtureHtmlServer()` for deterministic local Chromium testing.
- `observability/`: `browser.logger.ts`, `stagehand.metrics.ts`, and `browser.tracing.ts`.

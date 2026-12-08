# Stagehand V4 Migration Audit

Date: 2026-12-08  
Base Commit: `10c63b68b9028043530194ce439a5be6070105e9` (`main`)  
Migration Branch: `feature/stagehand-scraping-integration`

## 1. Existing Scraping Architecture

- **Provider Contract (`packages/scraping-contracts/src/index.ts`)**: Defines `ScrapingProvider` (`validateInput`, `start`, `getRunStatus`, `getDatasetItems`, `cancel`, `healthCheck`) and `NormalizedReview`.
- **Previous Live Provider (`packages/scraping-contracts/src/providers/apify-provider.ts`, `apify-helpers.ts`)**: `ApifyScrapingProvider`, `ApifyClient`, `ApifyActorRunner`, `ApifyRunMonitor`, `ApifyDatasetReader`, `ApifyWebhookHandler`, `ApifyUsageTracker`, `ApifyErrorMapper`, `ActorConfigRegistry`.
- **Fixture Provider (`packages/scraping-contracts/src/providers/fixture-provider.ts`)**: `FixtureScrapingProvider` reading JSON fixtures from `fixtures/`.
- **Marketplace URL Resolution (`packages/scraping-contracts/src/marketplace-resolver/`)**: `MarketplaceResolver`, `AmazonUrlParser`, `FlipkartUrlParser`, `CanonicalUrlBuilder`, `UnsupportedMarketplaceHandler` (SSRF allowlist).
- **Worker (`apps/worker/src/`)**: `apps/worker/src/main.ts` + `apps/worker/src/queues/worker-runtime.ts` (BullMQ scaffolding for 8 queues) + `apify-client@3.0.0` dependency (unused directly at runtime).

## 2. Existing Data Flow

1. `POST /api/v1/analyze` or `POST /api/v1/data-lab/scrape` validates URL via `MarketplaceResolver.resolve()`.
2. `BudgetQuotaService` checks daily quotas, concurrent jobs, global USD cap, and kill switch.
3. `PipelineRunnerService` (`apps/api/src/jobs/pipeline-runner.service.ts`) executes or enqueues `analysis_jobs`.
4. Scraper collects raw items -> stored in `raw_dataset_files` -> `createReviewNormalizer()` -> `ReviewQualityEngine` -> `ProductIntelligencePipeline` -> `calculateTruthScore()` (`v1.0.0`) -> persisted report & `score_snapshots`.

## 3. Existing Database Relationships

- `scraping_jobs` -> references `analysis_jobs(id)`, `product_listings(id)`, `auth.users(id)`.
- `scraping_runs` -> references `scraping_jobs(id)`, currently stores `actor_id`, `actor_run_id`, `dataset_id`, `actor_status`.
- `webhook_events` -> Apify webhook deduplication table.
- `raw_dataset_files` -> references `scraping_run_id`, `product_listing_id`.
- `api_credentials` -> currently `CHECK (provider IN ('apify'))`.

## 4. Existing API Contracts & Consumers of Old Provider

- `POST /api/v1/webhooks/apify` (`apps/api/src/webhooks/webhooks.controller.ts`) — Apify-only webhook handler.
- `POST/DELETE /api/v1/data-lab/credentials/apify` (`apps/api/src/data-lab/data-lab.controller.ts`) — Apify BYOK storage.
- `GET /api/v1/admin/scraping`, `GET /api/v1/admin/providers`, `GET /api/v1/health/ready` — inspect `scrapingRuns`, `providerConfigs`, and `SCRAPING_PROVIDER`.
- `.env.example`, `packages/config/src/index.ts` — `APIFY_API_TOKEN`, `APIFY_AMAZON_ACTOR_ID`, `APIFY_FLIPKART_ACTOR_ID`, `APIFY_WEBHOOK_SECRET`, `APIFY_POLL_INTERVAL_MS`, `APIFY_MAX_RUN_DURATION_MS`.

## 5. Breaking-Change Risks & Mitigation

1. **Historical report compatibility**: Never drop `scraping_runs` or `raw_dataset_files` columns (`actor_id`, `actor_run_id`) or existing `truth_scores` / `reviews` records; add new Stagehand browser tables (`browser_sessions`, `browser_runs`, `browser_events`, `scraping_page_checkpoints`, `review_extraction_attempts`) and additive columns (`browser_provider`, `current_page_number`, `failed_review_count`) via forward SQL migrations.
2. **Public API compatibility**: Preserve `/api/v1/analyze`, `/api/v1/jobs/*`, `/api/v1/products/*`, `/api/v1/compare`, `/api/v1/assistant/*`, `/api/v1/data-lab/*`, `/api/v1/admin/*`, and `/api/v1/health/*`. Add `/api/v1/health` and `/api/v1/admin/browser-health`.
3. **Node.js Runtime Compatibility**: Local machine runs `node v22.12.0` while `@browserbasehq/stagehand@4.5.0` declares `engines: { node: '>=22.18.0' }`. Must verify actual Stagehand V4 launch/extract behavior on `v22.12.0` during Milestone 1 and document clearly.
4. **AI Separation**: Stagehand browser AI (`STAGEHAND_MODEL_*`) must remain strictly decoupled from ProductTruth Intelligence AI (`AI_PROVIDER`, `AI_MODEL`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`).

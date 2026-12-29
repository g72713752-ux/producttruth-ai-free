# Apify Actor Service Scraping Integration (Local Clones)

ProductTruth AI collects live **standard** jobs through the two local Apify Actor clones exposed by the actor service HTTP API (default `http://127.0.0.1:8090`). No Apify cloud token is required for this local path, and the provider uses Node 22's built-in `fetch` — there is no new npm dependency, no shelling out to Python, and no Python logic copied into TypeScript.

## Provider

`ApifyActorsScrapingProvider` (also exported as `ApifyScrapingProvider`) lives in `packages/scraping-contracts/src/providers/apify-actors-provider.ts` and implements `ScrapingProvider` with `name = 'apify'`.

Supported actor service endpoints:

| Method | Path                | Purpose                                                                            |
| ------ | ------------------- | ---------------------------------------------------------------------------------- |
| `GET`  | `/health`           | Service liveness (`ok: true`, available actors)                                    |
| `GET`  | `/api/actors`       | Actor metadata; used by health checks to verify configured actor IDs are available |
| `POST` | `/api/run/flipkart` | Run the Flipkart reviews actor clone (`MgqDrxBkXJGDF4P7I`)                         |
| `POST` | `/api/run/amazon`   | Run the Amazon reviews actor clone (`R8WeJwLuzLZ6g4Bkk`)                           |

The local actor service executes a run synchronously and returns the complete dataset in the POST response. The provider stores the returned items in memory and serves them through `getDatasetItems()` pagination with `provider = 'apify'`, `actorId` set to the configured actor ID, and `estimatedCostUsd = 0` / `actualCostUsd = 0` (`USD`). No browser session, browser run, or page checkpoint rows are created for Apify jobs.

## Server Environment Configuration

```env
SCRAPING_PROVIDER=apify
APIFY_ACTOR_SERVICE_URL=http://127.0.0.1:8090
APIFY_FLIPKART_ACTOR_ID=MgqDrxBkXJGDF4P7I
APIFY_AMAZON_ACTOR_ID=R8WeJwLuzLZ6g4Bkk

# Timeouts, polling, and request limits
APIFY_REQUEST_TIMEOUT_MS=15000
APIFY_RUN_TIMEOUT_MS=300000
APIFY_POLL_INTERVAL_MS=1000
APIFY_POLL_TIMEOUT_MS=180000
APIFY_MAX_DURATION_MS=240000
APIFY_MAX_REVIEWS_PER_PRODUCT=100
APIFY_MAX_PAGES_PER_RUN=20
APIFY_AMAZON_SORT=helpful

# Optional: bearer token forwarded to the actor service gateway
APIFY_API_TOKEN=
# Optional per-run proxy override forwarded as proxyConfiguration.proxyUrl.
# Leave blank to use the actor service's own config/proxy.json / ACTOR_PROXY_URL.
APIFY_PROXY_URL=
APIFY_FLIPKART_PROXY_URL=
APIFY_AMAZON_PROXY_URL=
```

`hasLiveApifyConfig(config)` is true when `SCRAPING_PROVIDER=apify`, `APIFY_ACTOR_SERVICE_URL` is a valid absolute HTTP(S) URL, and both actor IDs are non-empty. The service URL is configurable; the actor IDs default to the qualified local clone IDs above and can be overridden from server configuration.

## Actor Inputs

### Flipkart (`MgqDrxBkXJGDF4P7I`)

```json
{
  "startUrl": "https://www.flipkart.com/.../p/itm...?pid=...",
  "results_wanted": 20,
  "max_pages": 20
}
```

The provider passes `input.canonicalUrl` as `startUrl` and `maxReviews` as `results_wanted`.

### Amazon (`R8WeJwLuzLZ6g4Bkk`)

```json
{
  "productUrls": [{ "url": "https://www.amazon.in/dp/B09XS7JWHH" }],
  "maxReviews": 20,
  "sort": "helpful",
  "filterByRatings": ["allStars"],
  "includeGdprSensitive": false,
  "reviewsUseProductVariantFilter": false,
  "reviewsFilterByKeywords": [],
  "scrapeProductDetails": true,
  "reviewsAlwaysSaveCategoryData": false,
  "deduplicateRedirectedAsins": true
}
```

`sort` comes from `APIFY_AMAZON_SORT` (`helpful` or `recent`).

## Pipeline Wiring

Both analysis pipelines prefer Apify for live collection:

- `apps/worker/src/pipeline/analysis-pipeline.executor.ts` (standalone worker / BullMQ)
- `apps/api/src/jobs/pipeline-runner.service.ts` (in-memory local API pipeline)

Provider resolution for `standard` jobs:

1. `SCRAPING_PROVIDER=apify` with a valid `APIFY_ACTOR_SERVICE_URL` → `apify` provider.
2. Rollback: `SCRAPING_PROVIDER=stagehand` → Stagehand browser provider (API pipeline), or `SCRAPING_PROVIDER=browser` + `BROWSER_ENABLED=true` → Hermes Chromium browser provider (API and worker pipelines). The legacy browser/Stagehand code and configuration are unchanged.
3. Outside tests, if no live provider is configured, the job fails instead of silently using sample fixtures.

`sample` mode always uses `FixtureScrapingProvider`. `byok` remains retired and fails with an explicit error. `scraping_jobs.provider`, `scraping_runs.provider`, and `raw_dataset_files.provider` are `apify`; `scraping_runs.actor_id` / `raw_dataset_files.actor_id` are the configured actor ID; scraping and live-usage costs are `0 USD`.

Polling is provider-aware via `resolveScrapingPollPolicy()` / `waitForScrapingRunStatus()` and uses `APIFY_POLL_INTERVAL_MS`, `APIFY_POLL_TIMEOUT_MS`, and `APIFY_MAX_DURATION_MS` instead of the old hard-coded 30 × 1s loop.

## Health, Readiness, Data Lab, and Agent Tools

- `GET /api/v1/health` and `GET /api/v1/health/ready` keep existing keys and add `apifyConfigured`, `apifyActorServiceUrl`, and `liveScrapingConfigured`. When `SCRAPING_PROVIDER=apify`, `browserProvider` is `null` rather than a misleading Stagehand browser value.
- `GET /api/v1/admin/browser-health` and `GET /api/v1/admin/system-health` check `GET /health` + `GET /api/actors` on the actor service when Apify is configured and report `provider: 'apify'`, `apifyConfigured: true`, and the actor service URL (never tokens or proxy credentials).
- `GET /api/v1/data-lab/quota` keeps existing keys and reports `scrapingProvider: 'apify'`, `browserProvider: null`, and `apifyConfigured`.
- Trust Agent product tools treat Apify, browser, and Stagehand configurations as valid live collection providers while still requiring sample mode for unconfigured deployments.
- Admin provider settings seed an `apify` provider entry without exposing tokens or proxy credentials.

## Amazon Sign-In Gate & Error Items

Logged-out Amazon sessions can hit Amazon's sign-in gate. The Amazon actor then returns an error item instead of review rows:

```json
{
  "error": "no_results_found",
  "errorDescription": "Amazon hides customer reviews from logged-out sessions (sign-in gate)...",
  "input": "https://www.amazon.in/dp/...",
  "url": "https://www.amazon.in/dp/..."
}
```

Error items are **not** synthesized into reviews. Normalizers reject them with `MALFORMED_RECORD` + `MISSING_CONTENT`; the raw dataset still records the actor output for provenance. If no reviews are accepted, the analysis job finishes as `PARTIAL` with `error_code = 'AMAZON_SIGN_IN_REQUIRED'` and a clear `error_message`. To collect Amazon review rows, configure a logged-in `AMAZON_COOKIE` on the actor service (or its `amazonCookie` input extension). The Flipkart actor does not require sign-in for public reviews.

Other actor error items (for example `product_not_found` or `invalid_url`) likewise produce `PARTIAL` with `error_code = 'SCRAPING_ERROR_ITEMS'` and an explicit message.

## Verification

- Unit tests: `packages/scraping-contracts/src/providers/apify-actors-provider.unit.test.ts`, normalizer tests, config tests, and `apps/worker/src/pipeline/apify-pipeline.unit.test.ts`.
- Optional live smoke test (skipped by default):
  ```bash
  RUN_LIVE_APIFY_TESTS=true APIFY_ACTOR_SERVICE_URL=http://127.0.0.1:8090 \
    pnpm test:integration -- packages/scraping-contracts/src/providers/apify-actors-provider.int.test.ts
  ```
- Manual live smoke script (after building packages):
  ```bash
  node scripts/verify-live-apify.mjs
  ```

## Rollback

1. Set `SCRAPING_PROVIDER=browser` with `BROWSER_ENABLED=true` (Hermes Chromium) or `SCRAPING_PROVIDER=stagehand` with `STAGEHAND_ENABLED=true` and restart API/worker. No code rollback or schema migration is required.
2. For sample-only/offline mode set `SCRAPING_PROVIDER=fixture` (live standard jobs will refuse to start, never silently fall back).
3. The legacy diagnostics and Stagehand rollback docs remain valid (`docs/STAGEHAND_ROLLBACK_PLAN.md`).

# Stagehand Rollback Plan

## 1. Emergency Instant Disable (No Code Deploy Required)

1. **Runtime Kill Switch**: Call `POST /api/v1/admin/scraping/kill-switch` (or toggle in Admin Console -> Scraping). Live browser scraping immediately halts while Sample Mode remains 100% functional.
2. **Environment Downgrade**: Set `SCRAPING_PROVIDER=fixture` and `STAGEHAND_ENABLED=false` on API/worker deployments and restart processes.

## 2. Switching Browser Backend Without Code Changes

- If local container Chromium encounters resource pressure, switch `STAGEHAND_BROWSER_PROVIDER=browserbase` with `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID`.

## 3. Database Compatibility

- Migration `20261208000004_stagehand_browser_scraping.sql` is strictly **forward additive** (`ADD COLUMN IF NOT EXISTS` + 5 new tables).
- Existing `analysis_jobs`, `scraping_jobs`, `reviews`, and `truth_scores` rows remain completely intact and queryable if application binaries are rolled back.

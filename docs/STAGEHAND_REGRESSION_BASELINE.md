# Stagehand Regression Baseline

Date: 2026-12-08  
Base Commit: `10c63b68b9028043530194ce439a5be6070105e9` (`main`)

## 1. Baseline Test Results (Pre-Migration)

- `pnpm format:check`: PASS
- `pnpm lint`: PASS (0 errors, 0 warnings)
- `pnpm typecheck`: PASS across all 11 workspace projects
- `pnpm test:unit`: PASS — 7 files, 24 tests
- `pnpm test:integration`: PASS — 3 files, 11 tests
- `pnpm build`: PASS — all 8 `packages/*`, `apps/api`, `apps/worker`, `apps/web`
- `pnpm test:e2e`: PASS — 1 Playwright Chromium end-to-end suite (5.9s)
- `node scripts/verify-live-ai.mjs`: PASS — TokenRouter `deepseek/deepseek-v4.1-flash-1017-free`

## 2. Preserved API Endpoints

- `GET /api/v1/health/live`, `GET /api/v1/health/ready`
- `POST /api/v1/auth/local/signup`, `POST /api/v1/auth/local/login`, `GET /api/v1/auth/me`
- `PATCH /api/v1/users/me`, `DELETE /api/v1/users/me`
- `POST /api/v1/marketplaces/resolve`
- `POST /api/v1/analyze`, `GET /api/v1/jobs`, `GET /api/v1/jobs/:jobId`, `GET /api/v1/jobs/:jobId/stream`, `POST /api/v1/jobs/:jobId/cancel`
- `GET /api/v1/products`, `GET /api/v1/products/saved`, `POST/DELETE /api/v1/products/:id/save`, `GET /api/v1/products/:id`, `GET /api/v1/products/:id/report`, `GET /api/v1/products/:id/reviews`, `GET /api/v1/products/:id/aspects`, `GET /api/v1/products/:id/score-history`
- `POST /api/v1/compare`, `GET /api/v1/comparisons`, `GET /api/v1/comparisons/:id`, `DELETE /api/v1/comparisons/:id`
- `POST /api/v1/assistant/conversations`, `GET /api/v1/assistant/conversations`, `GET /api/v1/assistant/conversations/:id`, `POST /api/v1/assistant/ask`
- `GET /api/v1/data-lab/quota`, `GET /api/v1/data-lab/datasets`, `GET /api/v1/data-lab/datasets/:id`, `POST /api/v1/data-lab/scrape`, `GET /api/v1/data-lab/jobs/:id`, `GET /api/v1/data-lab/history`, `POST /api/v1/data-lab/export`, `GET /api/v1/data-lab/export/:id`
- `GET /api/v1/admin/*`, `PATCH /api/v1/admin/*`, `POST /api/v1/admin/scraping/kill-switch`, `POST /api/v1/admin/scraping/resume`

## 3. Preserved Web Routes (30 routes)

`/`, `/login`, `/signup`, `/forgot-password`, `/dashboard`, `/analyze`, `/analysis/[jobId]`, `/products/[productId]`, `/products/[productId]/reviews`, `/products/[productId]/insights`, `/compare`, `/assistant`, `/data-lab/*` (8 routes), `/settings`, `/admin/*` (11 routes).

## 4. Preserved Scoring & Database Guarantees

- Truth Score `v1.0.0` weights (`0.35 / 0.25 / 0.15 / 0.15 / 0.10`), `<10` ineligible rule, `10-19` preliminary rule, and separate deterministic confidence formula remain untouched.
- Existing 30 Supabase tables, RLS policies, and private Storage buckets remain intact; Stagehand additions will use forward SQL migration `20261208000004_stagehand_browser_scraping.sql`.

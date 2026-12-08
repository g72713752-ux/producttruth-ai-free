# Stagehand Deployment & Operations Guide

## 1. Local Chromium Worker Container (`infrastructure/docker/Dockerfile.worker`)

- Base image: `node:22-bookworm-slim` with `chromium`, `fonts-liberation`, and required GTK/NSS/X11 shared libraries installed.
- Runs under non-root user `node` with `CHROME_EXECUTABLE_PATH=/usr/bin/chromium`.
- **Important Runtime Flag**: Allocate sufficient shared memory (`--shm-size=1gb` in Docker/ECS) for Chromium rendering processes.

## 2. Environment Variables

| Variable                             | Purpose                                                       | Default   |
| ------------------------------------ | ------------------------------------------------------------- | --------- |
| `SCRAPING_PROVIDER`                  | `'fixture'` (offline samples) or `'stagehand'` (live browser) | `fixture` |
| `STAGEHAND_ENABLED`                  | Enable Stagehand module initialization                        | `true`    |
| `STAGEHAND_BROWSER_PROVIDER`         | `'local'` (Chromium) or `'browserbase'` (cloud)               | `local`   |
| `STAGEHAND_HEADLESS`                 | Run Chromium headless                                         | `true`    |
| `STAGEHAND_BROWSER_MAX_CONCURRENCY`  | Max parallel browser sessions per worker                      | `2`       |
| `CHROME_EXECUTABLE_PATH`             | Explicit browser path (auto-discovers if blank)               | `""`      |
| `STAGEHAND_MODEL_*`                  | Optional fallback extraction LLM (decoupled from `AI_*`)      | `""`      |
| `BROWSERBASE_API_KEY` / `PROJECT_ID` | Required only when `STAGEHAND_BROWSER_PROVIDER=browserbase`   | `""`      |

## 3. Supabase Database Migration

Apply forward additive migration `supabase/migrations/20261208000004_stagehand_browser_scraping.sql` via Supabase CLI (`supabase db push` or `pnpm db:reset` in local dev) before starting updated API/worker processes.

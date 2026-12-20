# ProductTruth AI

**ProductTruth AI** is a production-grade product intelligence platform that turns marketplace customer feedback (Amazon and Flipkart) into deterministic, evidence-backed Product Truth Scores, aspect sentiment breakdowns, suspicious-pattern signals, product comparisons, and grounded AI shopping guidance.

## Architecture

Monorepo managed with `pnpm` workspaces (`pnpm@10.34.7`):

- `apps/web` — Next.js + React + Tailwind CSS customer, Data Lab, admin, and product-agnostic Agent chat with streamed tool activity and verified review citations
- `apps/api` — NestJS REST API + OpenAPI/Swagger + RBAC
- `apps/worker` — BullMQ asynchronous background worker with local Chromium scraping, ingestion, normalization, deduplication, AI analysis, and scoring
- `packages/shared-contracts` — Canonical enums, job state machine, and DTO contracts
- `packages/database-types` — Generated Supabase PostgreSQL TypeScript types
- `packages/validation` — Shared Zod schemas for external boundaries
- `packages/scraping-contracts` — Provider-independent scraping interface and normalized review contract
- `packages/ai-contracts` — Provider-independent structured AI contract
- `packages/scoring-engine` — Deterministic Product Truth Score & confidence engine (`v1.0.0`)
- `packages/logger` — Structured JSON Pino logger with secret redaction
- `packages/config` — Validated environment configuration loader
- `supabase/` — Single source of truth PostgreSQL SQL migrations, RLS policies, config, seed data, and DB tests

## Prerequisites

- **Node.js**: `>=22.12.0` (verified locally on `v22.12.0`; Node 26 LTS supported when available in runtime)
- **pnpm**: `10.34.7` (pinned via `packageManager`)
- **Docker** (optional for local mode; required for local Redis and `supabase start`)

## Quick Start (Local Mode without External Credentials)

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Verify build, lint, typecheck, and tests:
   ```bash
   pnpm lint
   pnpm typecheck
   pnpm test
   pnpm build
   ```
4. Start development services:
   ```bash
   pnpm dev
   ```

## Infrastructure & External Services

- **Local Redis**: `docker compose up -d`
- **Local Supabase**: `pnpm supabase:start` / `pnpm db:reset` / `pnpm db:types`
- **Live Scraping**: Configure `SCRAPING_PROVIDER=browser`, `BROWSER_ENABLED=true`, and `BROWSER_PROVIDER=local`. Install Chromium with `pnpm exec playwright install chromium` if Chrome/Chromium is not already available.
- **Live AI**: Configure `AI_PROVIDER=tokenrouter` / `openai` (with `OPENAI_API_KEY` and `OPENAI_BASE_URL`) or `AI_PROVIDER=gemini` (with `GEMINI_API_KEY`)

See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for current milestone progress and verification status.

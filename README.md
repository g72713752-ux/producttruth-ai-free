# EMPIRIC

**EMPIRIC** is an evidence-backed research and Trust Intelligence platform. It collects information from connected, authorized sources, preserves provenance, retrieves supporting records, and produces transparent analysis with citations and explicit uncertainty. Amazon and Flipkart are the currently implemented sources; Reddit and LinkedIn remain planned integrations and are not presented as available.

The Trust Intelligence Agent is EMPIRIC's shared evidence layer. Its source-aware retrieval and citation verification support grounded product research and can be reused by analysis and comparison workflows.

## Trust Intelligence Agent

The Agent can search stored Amazon and Flipkart reviews, compare evidence, answer follow-up questions, retain research history, expand supporting records, and export reports. Citations are checked against retrieved records; when evidence is missing, the Agent says so instead of substituting sample data. Synthetic demo reviews are labeled separately from collected reviews.

The current interface also supports source selection, research on simple text/CSV/JSON/Markdown documents, and user-controlled personal memory. Document passages are user-provided material, not independently verified evidence. Reddit and LinkedIn are planned connectors only and are not available sources.

## Architecture

Monorepo managed with `pnpm` workspaces (`pnpm@10.34.7`):

- `apps/web` — Next.js + React + Tailwind CSS customer, Data Lab, and admin web application
- `apps/api` — NestJS REST API + OpenAPI/Swagger + RBAC
- `apps/worker` — BullMQ asynchronous background worker with Stagehand V4 browser scraping, ingestion, normalization, deduplication, AI analysis, and scoring
- `packages/shared-contracts` — Canonical enums, job state machine, and DTO contracts
- `packages/database-types` — Generated Supabase PostgreSQL TypeScript types
- `packages/validation` — Shared Zod schemas for external boundaries
- `packages/scraping-contracts` — Provider-independent scraping interface and normalized review contract
- `packages/ai-contracts` — Provider-independent structured AI contract
- `packages/scoring-engine` — Deterministic Truth Score & confidence engine (`v1.0.0`)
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

When opening the Next.js development server through a forwarded hostname, set
`NEXT_ALLOWED_DEV_ORIGINS` to a comma-separated list of allowed hostnames before starting `apps/web`.

## Infrastructure & External Services

- **Local Redis**: `docker compose up -d`
- **Local Supabase**: `pnpm supabase:start` / `pnpm db:reset` / `pnpm db:types`
- **Live Scraping (Worker pipeline)**: Configure `SCRAPING_PROVIDER=browser`, `BROWSER_ENABLED=true`, and `BROWSER_PROVIDER=local` (or `browserbase` with `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID`). Stagehand (`SCRAPING_PROVIDER=stagehand`) remains available for direct scrapes and diagnostics.
- **Live AI**: Configure `AI_PROVIDER=tokenrouter` / `openai` (with `OPENAI_API_KEY` and `OPENAI_BASE_URL`) or `AI_PROVIDER=gemini` (with `GEMINI_API_KEY`)

See [docs/PRD.md](docs/PRD.md) for the full product requirements document, and [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for current milestone progress and verification status.

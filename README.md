# EMPIRIC

**EMPIRIC** is an evidence-backed research and Trust Intelligence platform. It collects information from connected, authorized sources, preserves provenance, retrieves supporting records, and produces transparent analysis with citations and explicit uncertainty. Amazon and Flipkart are the currently implemented sources; Reddit and LinkedIn remain planned integrations and are not presented as available.

The Trust Intelligence Agent is EMPIRIC's shared evidence layer. Its source-aware retrieval and citation verification support grounded product research and can be reused by analysis and comparison workflows.

## Trust Intelligence Agent

The Agent can search stored Amazon and Flipkart reviews, compare evidence, answer follow-up questions, retain research history, expand supporting records, and export reports. It can also discover real Amazon/Flipkart products from the open web using free public marketplace search and a local browser (no API key or credit card required) plus free web search via Wikipedia/DuckDuckGo Instant Answer, then run the standard analysis pipeline on the discovered product URL. Citations are checked against retrieved records; when evidence is missing, the Agent says so instead of substituting sample data. Synthetic demo reviews are labeled separately from collected reviews.

The current interface also supports source selection, research on simple text/CSV/JSON/Markdown documents, and user-controlled personal memory. Document passages are user-provided material, not independently verified evidence. Reddit and LinkedIn are planned connectors only and are not available sources.

## Architecture

Monorepo managed with `pnpm` workspaces (`pnpm@10.34.7`):

- `apps/web` — Next.js + React + Tailwind CSS customer, Data Lab, and admin web application
- `apps/api` — NestJS REST API + OpenAPI/Swagger + RBAC
- `apps/worker` — BullMQ asynchronous background worker with Apify actor service / Stagehand V4 / Hermes browser scraping, ingestion, normalization, deduplication, AI analysis, and scoring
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
- **Live Scraping (Worker + API pipelines)**: Recommended local path uses the two local Apify Actor clones via `SCRAPING_PROVIDER=apify` and `APIFY_ACTOR_SERVICE_URL=http://127.0.0.1:8090` (actor IDs `MgqDrxBkXJGDF4P7I` for Flipkart and `R8WeJwLuzLZ6g4Bkk` for Amazon). The service must be running locally (`uvicorn server:app --host 0.0.0.0 --port 8090` in the actor project); no Apify cloud token is required. See [docs/scraping/apify.md](docs/scraping/apify.md).
- **Rollback / legacy browser path**: Configure `SCRAPING_PROVIDER=browser`, `BROWSER_ENABLED=true`, and `BROWSER_PROVIDER=local` (or `browserbase` with `BROWSERBASE_API_KEY` + `BROWSERBASE_PROJECT_ID`), or `SCRAPING_PROVIDER=stagehand` with `STAGEHAND_ENABLED=true` (API pipeline and direct scrapes/diagnostics). Legacy browser/Stagehand code and configuration remain intact.
- **Sample mode**: `SCRAPING_PROVIDER=fixture` or job `mode=sample` always uses labeled local sample fixtures; live `standard` jobs never silently fall back to fixtures outside tests.
- **Live AI**: Configure `AI_PROVIDER=tokenrouter` / `openai` (with `OPENAI_API_KEY` and `OPENAI_BASE_URL`) or `AI_PROVIDER=gemini` (with `GEMINI_API_KEY`)

See [docs/PRD.md](docs/PRD.md) for the full product requirements document, and [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for current milestone progress and verification status.

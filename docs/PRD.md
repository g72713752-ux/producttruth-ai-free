# EMPIRIC — Product Requirements Document (PRD)

| Field            | Value                                                                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product          | EMPIRIC (formerly ProductTruth AI)                                                                                                                                                           |
| Document version | 1.0                                                                                                                                                                                          |
| Status           | Implementation-aligned production baseline                                                                                                                                                   |
| Last updated     | 2026-12-24                                                                                                                                                                                   |
| Audience         | Product, Engineering, QA, Security, Operations, Design, Founders                                                                                                                             |
| Source of truth  | This repository (`apps/*`, `packages/*`, `supabase/*`, `docs/*`)                                                                                                                             |
| Related docs     | `README.md`, `docs/architecture/*`, `docs/scoring/truth-score-v1.md`, `docs/database/*`, `docs/security/security-baseline.md`, `docs/data-lab/quotas.md`, `docs/testing/testing-strategy.md` |

> This PRD describes the product that exists in this repository and the requirements it must continue to satisfy during production hardening. Features that are planned, retired, or intentionally out of scope are explicitly marked so no existing capability is accidentally dropped or misrepresented.

---

## 1. Executive Summary

**EMPIRIC** is an evidence-backed research and Trust Intelligence platform. It collects information from connected, authorized sources, preserves full provenance, retrieves supporting records, and produces transparent analysis with citations and explicit uncertainty.

The product combines two complementary surfaces:

1. **Product Analysis & Reports** — submit an Amazon or Flipkart product URL, run a collection → normalization → quality → AI intelligence → deterministic scoring pipeline, and inspect a citation-backed report, review explorer, aspect metrics, and comparison view.
2. **Trust Intelligence Agent** — a conversational research workspace grounded strictly in retrieved Amazon and Flipkart evidence (stored or explicitly requested synthetic sample fixtures), with citation verification, document research, personal memory, session history, and export.

A **Data Lab** provides dataset inspection, quota-controlled collection, history, and JSON/CSV exports. An **Admin Console** provides operational telemetry, provider controls, quotas, kill switch, user/audit visibility, and system health.

**Core differentiation:**

- **Deterministic, versioned Truth Score (`v1.0.0`)** — transparent, reproducible scoring independent of LLM self-confidence.
- **Provenance-first data model** — raw payload checksums, normalized source fields, deterministic quality checks, AI outputs, and deterministic scores are stored separately.
- **Evidence verification** — agent citations are checked against retrieved records; missing evidence produces explicit abstention, never fabricated reviews.
- **Sample/live separation** — synthetic fixtures are explicitly labeled and never silently substituted for collected marketplace reviews.
- **Security by default** — strict marketplace SSRF/DNS controls, httpOnly session cookies with CSRF protection, owner-scoped data access, secret redaction, and least-privilege database functions.
- **Graceful degradation** — Mem0, external AI providers, browser scraping, and optional queues fail in controlled, observable ways.

**Current source coverage:** Amazon (`amazon.in`, `amazon.com`, `amazon.co.uk`) and Flipkart (`flipkart.com`). Reddit and LinkedIn are visible only as planned/unavailable connectors; they are not operational sources.

---

## 2. Problem Statement & Product Vision

### 2.1 Problem

Product research is fragmented across marketplaces, noisy, and vulnerable to manipulated or low-information reviews. Existing tools often produce opaque summaries without showing which reviews support a claim, how confident the conclusion is, or whether data is synthetic, stale, or unrepresentative.

Users need a system that:

- Collects product feedback in an auditable, reproducible way.
- Separates source-reported facts from deterministic classifications and AI inferences.
- Shows evidence for every substantive answer.
- Says “insufficient evidence” instead of inventing an answer.
- Respects quotas, budgets, and administrative emergency controls.

### 2.2 Vision

**Make product research auditable.** Every report and answer should be explainable from source record → normalization → quality classification → analysis → deterministic score → cited response.

### 2.3 Product Principles

1. **Evidence before opinion** — every claim should map to stored or explicitly requested sample records.
2. **Show uncertainty** — confidence, eligibility, warnings, and limitations are first-class outputs.
3. **Never hide provenance** — sample data is labeled; source fields are separated from model labels.
4. **Deterministic where possible** — quality checks, deduplication, and scoring are rule-based and versioned.
5. **Safe by construction** — external content is untrusted input; browser navigation and database access are constrained.
6. **Operator control** — quotas, global budget, provider enablement, and kill switch are admin-controlled.

---

## 3. Goals, Non-Goals, and Success Metrics

### 3.1 Goals

| ID  | Goal                      | Measure                                                                                                              |
| --- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| G1  | Grounded product research | Users can submit a supported marketplace URL and receive a completed report with citation/evidence references        |
| G2  | Trustworthy answers       | Agent refuses to answer substantive questions without retrieved evidence; citations verified against candidate set   |
| G3  | Transparent scoring       | Truth Score v1.0.0 reproducibly computed from documented inputs and weights                                          |
| G4  | Safe collection           | SSRF/DNS/redirect/browser security controls block private, local, metadata, and disallowed hosts                     |
| G5  | Quota & cost governance   | Free-tier quotas, daily global budget, and admin kill switch enforced before live collection                         |
| G6  | Data usability            | Users can inspect, filter, paginate, compare, and export review evidence and datasets                                |
| G7  | Operational control       | Admins can view health, jobs, scraping metadata, usage, providers, quotas, audit logs, and toggle kill switch        |
| G8  | Production readiness      | Typecheck, lint, format, unit, integration, build, and database checks pass; secrets and isolation controls verified |

### 3.2 Non-Goals (Current Release)

- Live Reddit or LinkedIn collection, sentiment, or professional-network search.
- Team/organization workspaces, sharing, or role granularity beyond `user` and `admin`.
- Guest-to-account migration or persistent guest history after session expiry.
- Purchasing, price tracking, inventory alerts, or checkout.
- PDF/image/spreadsheet interpretation or malware scanning for uploaded documents.
- Marketplace credential scraping or bypassing marketplace access controls/CAPTCHAs.
- Redistributing raw marketplace data outside user-authorized exports.
- Guaranteeing review authenticity or legal compliance for third-party source terms; operators must confirm source permissions.

### 3.3 Success Metrics

| Area        | Metric                                                                                       | Target / guardrail                                       |
| ----------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Activation  | New user runs or views sample analysis                                                       | Track first report or agent answer                       |
| Reliability | Analysis job completion rate                                                                 | ≥ 95% excluding user-input/quota/blocked-source failures |
| Grounding   | Agent substantive answers with ≥ 1 verified citation or explicit insufficient-evidence state | 100%                                                     |
| Safety      | Zero fabricated review IDs in verified citations                                             | 100% (hard invariant)                                    |
| Quotas      | Live jobs exceeding configured daily budget/quota                                            | 0                                                        |
| Latency     | Sample analysis end-to-end (local)                                                           | Interactive (< a few seconds in local mode)              |
| Operations  | `/health/ready` status correctness for Redis/Supabase outages                                | 100%                                                     |
| Security    | Secrets in tracked source / unauthorized cross-user access                                   | 0                                                        |

---

## 4. Personas & Jobs to Be Done

| Persona                                  | Primary JTBD                                                                                          | Current capabilities                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Evidence-driven shopper / researcher** | “Help me understand whether a product’s reviews are trustworthy and what recurring complaints exist.” | Landing/sample analysis, Analyze, report, review explorer, comparison, Assistant, history                                 |
| **Trust Agent power user**               | “Ask follow-ups, compare sources, upload a short document, save preferences, export findings.”        | Agent conversations, source filters, product selection, document retrieval, memory, session search, SSE streaming, export |
| **Data Lab analyst**                     | “Inspect datasets, run controlled collection, track quotas/history, export JSON/CSV.”                 | Data Lab datasets/explorer/scraper/playground/history/exports/settings                                                    |
| **Workspace owner**                      | “Manage profile, display name, default marketplace, theme, session, account deletion.”                | Settings, auth cookies/logout, account deletion                                                                           |
| **Administrator / operator**             | “Monitor health, jobs, usage, providers, quotas; pause scraping; audit changes.”                      | Admin overview/jobs/scraping/providers/quotas/usage/datasets/logs/system-health, kill switch, retry/cancel                |

**Workspace model:** personal workspace per authenticated `owner` (`user_id` / UUID owner). No tenant/team hierarchy in this release.

**Permission matrix:**

| Capability                                                      | Guest (local mode)     | User | Admin                            |
| --------------------------------------------------------------- | ---------------------- | ---- | -------------------------------- |
| Sample analysis / Agent / Data Lab sample                       | Yes (guest account)    | Yes  | Yes                              |
| Live collection (quota permitting)                              | Limited by guest quota | Yes  | Yes                              |
| Own conversations, memory, exports, saved products, comparisons | Yes                    | Yes  | Own + admin read where specified |
| Admin console endpoints                                         | No                     | No   | Yes                              |
| Global kill switch / quotas / providers                         | No                     | No   | Yes                              |

---

## 5. Product Scope & Information Architecture

### 5.1 Client Routes (Next.js App Router)

| Route                                   | Purpose                                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/`                                     | EMPIRIC Trust Agent home (landing/overview preserved at `/overview`)                           |
| `/overview`                             | Product landing/marketing overview with labelled sample illustrations                          |
| `/login`, `/signup`, `/forgot-password` | Authentication, account creation, recovery/reset                                               |
| `/dashboard`                            | Products, latest truth scores, jobs, saved items, quota snapshot                               |
| `/analyze`                              | Marketplace URL resolver and analysis intake                                                   |
| `/analysis/[jobId]`                     | Pipeline progress, stage timeline, counts, cancel action, report link                          |
| `/products/[productId]`                 | Persisted report: score, components, insights, aspects, timeline, assistant, save toggle       |
| `/products/[productId]/reviews`         | Review Explorer with source/model attribution, filters, sorting, pagination                    |
| `/products/[productId]/insights`        | Aspect metrics and historical score snapshots                                                  |
| `/compare`                              | Product selection and comparison engine results                                                |
| `/assistant`                            | Trust Intelligence Agent workspace (conversations, sources, memory, settings, export)          |
| `/data-lab` + subroutes                 | Data Lab overview, datasets, scraper, explorer, playground, history, exports, settings         |
| `/admin` + subroutes                    | Admin overview, users, jobs, scraping, providers, quotas, usage, datasets, logs, system health |
| `/settings`                             | Profile, default marketplace, theme, logout, account deletion                                  |

### 5.2 API Base

- Prefix: `/api/v1`
- Swagger/OpenAPI: `/api/v1/docs`
- Health: `/api/v1/health`, `/api/v1/health/live`, `/api/v1/health/ready`
- Web app proxies `/api/v1` to the API (`API_INTERNAL_URL`) or bundled embedded API in preview/local host.

### 5.3 Runtime Modes

| Dimension   | Local/dev                                                                                                  | Production                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Persistence | `PERSISTENCE_MODE=local-memory` (file-backed `.local-data/producttruth-state.json` unless `NODE_ENV=test`) | `PERSISTENCE_MODE=supabase` (PostgreSQL + Supabase Auth/Storage)                                                                           |
| Queue       | `QUEUE_MODE=in-memory` (sets timeout-based in-process execution)                                           | `QUEUE_MODE=bullmq` with Redis + standalone worker                                                                                         |
| Scraping    | `SCRAPING_PROVIDER=fixture` for sample; browser/Stagehand when configured                                  | Hermes browser (`SCRAPING_PROVIDER=browser`, `BROWSER_ENABLED=true`) for worker pipeline; Stagehand remains for direct scrapes/diagnostics |
| AI          | `AI_PROVIDER=mock` allowed outside production                                                              | `mock` forbidden in production; live provider required (`tokenrouter`/`openai`/`gemini`)                                                   |

---

## 6. Functional Requirements

Each requirement has an ID used for QA traceability. **P0** = launch blocker, **P1** = important, **P2** = enhancement/ops quality.

### 6.1 Authentication, Sessions, and Accounts

| ID      | Priority | Requirement                      | Acceptance criteria                                                                                                                                                                                                                                                 |
| ------- | -------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AUTH-1  | P0       | Email/password signup and login  | Local mode validates email/password (min 8, max 128) and stores salted scrypt verifier; Supabase mode uses publishable client signUp/signInWithPassword.                                                                                                            |
| AUTH-2  | P0       | Session cookie auth              | Successful login/signup/guest response sets `pt_session` as `HttpOnly`, `SameSite=Lax`, `Path=/`; `Secure` in production/HTTPS; 1-hour max age. Browser client never stores tokens in localStorage.                                                                 |
| AUTH-3  | P0       | CSRF protection                  | Cookie-authenticated unsafe methods require matching `pt_csrf` cookie and `x-csrf-token` header (timing-safe compare); cross-origin unsafe requests with disallowed `Origin` return 403 `CSRF_ORIGIN_INVALID`; missing/mismatched token returns 403 `CSRF_INVALID`. |
| AUTH-4  | P0       | CSRF bootstrap endpoint          | `GET /auth/csrf` issues/returns a valid token cookie; web client calls it lazily before mutating requests.                                                                                                                                                          |
| AUTH-5  | P0       | Bearer compatibility             | AuthGuard accepts httpOnly session cookie first; `Authorization: Bearer <token>` remains supported for non-browser API clients/tests (no CSRF requirement for Bearer).                                                                                              |
| AUTH-6  | P0       | Logout                           | `POST /auth/logout` (CSRF-protected when cookie-authenticated) clears session, hint, and CSRF cookies; client clears UI state and session hint.                                                                                                                     |
| AUTH-7  | P0       | Route protection and RBAC        | All non-auth product/assistant/data-lab endpoints require AuthGuard; admin endpoints require AuthGuard + AdminGuard and return 403 `FORBIDDEN_ADMIN_ONLY` for non-admins.                                                                                           |
| AUTH-8  | P1       | Guest sessions (local mode only) | In local mode only, `POST /auth/guest` creates an isolated guest account and session cookie; in Supabase mode returns 400 prompting sign-in.                                                                                                                        |
| AUTH-9  | P1       | Password recovery                | Supabase mode supports `POST /auth/recover` email link and `POST /auth/reset-password` token-based password update; local mode returns explicit unavailable/not-configured errors.                                                                                  |
| AUTH-10 | P1       | Session expiry                   | Expired/invalid tokens return 401 with structured error code; client clears user state on 401. No refresh-token flow in current release.                                                                                                                            |
| AUTH-11 | P1       | Profile & account deletion       | `GET /auth/me` returns user + profile; `PATCH /users/me` updates `fullName`/`defaultMarketplace`; `DELETE /users/me` deletes auth user/profile/private data.                                                                                                        |
| AUTH-12 | P1       | Signup bootstrap resilience      | `handle_new_user()` creates profile + default `user` role; failures are logged (audit log + warning) and do not block `auth.users` creation.                                                                                                                        |

**Assumptions/limits:** Cookie policy assumes same-site web/API deployment (`SameSite=Lax`); cross-site deployments require `SameSite=None; Secure`. Local signed tokens are stateless and valid until 1h expiry if copied; logout is client-cookie invalidation, not a global token revocation list. Supabase refresh tokens are not persisted by the API.

### 6.2 Workspace Shell & UX

| ID   | Priority | Requirement                | Acceptance criteria                                                                                                                           |
| ---- | -------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| UX-1 | P0       | Responsive workspace shell | AppShell provides sidebar/top nav, auth loading/gating, mobile menu, admin link only for admins.                                              |
| UX-2 | P1       | Theme                      | Light/dark toggle persists in `localStorage` (`pt_theme`) and applies `.dark` class.                                                          |
| UX-3 | P1       | Error/loading states       | Data fetching surfaces visible errors; stale async responses do not overwrite newer results; async actions catch and display failures.        |
| UX-4 | P1       | Session hint               | Non-sensitive `pt_session_hint=1` cookie lets the Agent UI decide when to bootstrap a guest session without exposing the session token to JS. |

### 6.3 Product Analysis Intake & Job Lifecycle

| ID     | Priority | Requirement                   | Acceptance criteria                                                                                                                                                                                                                      |
| ------ | -------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JOB-1  | P0       | Submit analysis               | `POST /analyze` accepts `{url, mode, reviewLimit, idempotencyKey?}` (`url` 10–2048 chars; mode `standard`/`sample`/`byok` schema, reviewLimit 10–200 default 20; idempotencyKey 8–128 optional).                                         |
| JOB-2  | P0       | URL resolution                | Only Amazon/Flipkart product URLs accepted; extracts ASIN/pid/itm token, canonicalizes URL, rejects malformed URLs, unsafe schemes/credentials/ports, unsupported hosts/pages with explicit error codes.                                 |
| JOB-3  | P0       | Idempotency/dedup             | Same user + idempotency key returns existing job with `deduplicated: true`; default key derives from user, resolved listing, mode, limit, and hour bucket. Concurrent Supabase inserts handle unique conflict by returning existing job. |
| JOB-4  | P0       | Quota/budget gate             | Before non-sample jobs: reject kill switch, global budget exhaustion, review limit over policy, daily products/reviews exceeded, concurrent jobs exceeded (403 with specific error code).                                                |
| JOB-5  | P0       | State machine                 | Statuses: `QUEUED → VALIDATING → SCRAPING → INGESTING → NORMALIZING → DEDUPLICATING → ANALYZING → SCORING → COMPLETED/PARTIAL`, plus `FAILED`, `CANCELLED`; only `FAILED → QUEUED` retry transition allowed.                             |
| JOB-6  | P0       | Progress and streaming        | Job responses include progress 0–100, counts, error fields, product/listing metadata; `GET /jobs/:jobId/stream` emits SSE snapshots until terminal.                                                                                      |
| JOB-7  | P0       | Terminal status semantics     | `PARTIAL` when `rawItems.length === 0                                                                                                                                                                                                    |     | acceptedNormalized.length === 0`; otherwise `COMPLETED`; failures set `FAILED`+ error code/message; cancellation sets`CANCELLED`. |
| JOB-8  | P1       | Cancel                        | Owner/admin can cancel non-terminal job (`POST /jobs/:jobId/cancel`); terminal jobs return `cancelled: false`; canceling a running job prevents further pipeline stages.                                                                 |
| JOB-9  | P1       | List/get with ownership       | `GET /jobs` lists current user's jobs with product/listing metadata; `GET /jobs/:jobId` enforces owner or admin access.                                                                                                                  |
| JOB-10 | P1       | In-memory vs BullMQ execution | In-memory mode schedules pipeline asynchronously in-process; BullMQ mode enqueues `{analysisJobId}` with retries/exponential backoff, removes retained terminal job before retry, and rejects enqueue when Redis unavailable.            |
| JOB-11 | P1       | Worker attempt handling       | Worker passes `attempt=attemptsMade+1` and `maxAttempts` from BullMQ options; non-retryable errors throw `UnrecoverableError`; transient failures retry; mid-flight recoverable statuses reset cleanly to `VALIDATING`.                  |
| JOB-12 | P2       | Retry eligibility             | Admin retry succeeds only for `FAILED` jobs; other states return an error and are not requeued.                                                                                                                                          |

### 6.4 Marketplaces, Collection & Browser Security

| ID     | Priority | Requirement                     | Acceptance criteria                                                                                                                                                                                                                                            |
| ------ | -------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| COL-1  | P0       | Supported marketplaces          | Amazon hosts: `amazon.in` (IN/INR), `amazon.com` (US/USD), `amazon.co.uk` (GB/GBP); Flipkart: `flipkart.com` (IN/INR) including `www.` hosts.                                                                                                                  |
| COL-2  | P0       | URL/SSRF policy                 | Reject localhost/private/internal/IP-literal hosts, non-http(s), embedded credentials, non-standard ports, metadata endpoints (including IPv4-mapped IPv6), secret-bearing URLs, and unsupported hosts/pages.                                                  |
| COL-3  | P0       | DNS rebinding defense           | DNS lookup performed at request route time; lookup errors and empty answers fail closed; resolved addresses checked against metadata/private/reserved ranges; post-connect `Response.serverAddr` revalidated and offending page closed.                        |
| COL-4  | P0       | Browser network guards          | Route interception applies URL/DNS policy to documents, XHR/fetch, WebSockets (`routeWebSocket`) and subresources; redirects landed URLs validated; outbound request policy uses marketplace allowlist/fixture origin controls.                                |
| COL-5  | P0       | Live collection providers       | Hermes browser providers: `local`, `cdp`, `browserbase`, `browser-use`, `firecrawl` (public HTTPS URL validation for Firecrawl); Stagehand provider remains for direct scrapes/diagnostics; fixture provider for sample mode.                                  |
| COL-6  | P0       | Sample mode                     | Uses local fixture files, labels records `is_sample=true`, never charges quota/budget, remains available under kill switch/budget exhaustion; UI clearly labels synthetic samples.                                                                             |
| COL-7  | P0       | Raw snapshot provenance         | Persist raw collected items JSON with SHA-256, byte size, record count, provider/actor info, storage path/bucket `raw-datasets`, and link to scraping run.                                                                                                     |
| COL-8  | P1       | Extraction validation           | Validate product/review candidates (rating bounds, required text, URL, schema); adapters detect page type, CAPTCHA/consent/login/rate-limit/empty states and pagination checkpoints; evidence verifier grounds extracted review text against source card text. |
| COL-9  | P1       | Browser concurrency & lifecycle | Enforce max concurrency, start/page/job timeouts, slot release on failure, session isolation per owner/name, session reuse policy check, cleanup on shutdown/expiry, launcher cleanup on early failure.                                                        |
| COL-10 | P1       | Browser tool security           | Model-facing CDP tools restrict dangerous method families (`Target.*`, `Browser.*`, `Storage.*`, `Fetch.*`, cookie/network fetch, `Runtime.callFunctionOn`, etc.); vault autofill uses session lock + origin re-check; dialogs have timeout/state handling.    |
| COL-11 | P2       | Direct scrape payloads          | Worker accepts `{marketplace, productExternalId, canonicalUrl, countryCode?, maxReviews?, idempotencyKey?}` for direct scrapes when browser module available.                                                                                                  |

**Bundle/package configuration:** Scraping environment groups include Hermes browser vars (`SCRAPING_PROVIDER=browser`, `BROWSER_ENABLED=true`, provider/timeouts/limits/executable/CDP/cloud keys/model vars) and legacy Stagehand vars (`STAGEHAND_*`). The worker analysis pipeline requires Hermes browser configuration for live standard jobs; Stagehand is used for direct scrapes/diagnostics.

### 6.5 Ingestion, Normalization, Deduplication & Quality

| ID    | Priority | Requirement                   | Acceptance criteria                                                                                                                                                                                                                                                                                                     |
| ----- | -------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ING-1 | P0       | Normalization                 | Provider-specific normalizers (Amazon, Flipkart, generic) map raw fields to `NormalizedReview` (`marketplace`, `countryCode`, `productExternalId`, `reviewId`, `rating`, `ratingScale`, `title`, `text`, `reviewDate`, `verifiedPurchase`, `helpfulVotes`, `variant`, `sourceUrl`, `scrapedAt`, `rawPayloadReference`). |
| ING-2 | P0       | Rejection reasons             | Reject with explicit codes: `MISSING_PROVENANCE`, `IDENTITY_MISMATCH`, `INVALID_RATING_BOUNDS`, `MISSING_CONTENT`, `INVALID_DATE`, `MALFORMED_RECORD`; rejected count tracked on job.                                                                                                                                   |
| ING-3 | P0       | Content hash                  | Normalize title + text (lowercase, strip punctuation, collapse whitespace) and hash SHA-256 for duplicate detection.                                                                                                                                                                                                    |
| ING-4 | P0       | Quality classification        | Deterministically classify into `QUALIFIED`, `LOW_INFORMATION`, `DUPLICATE`, `INVALID`, `SUSPICIOUS_PATTERN`, `UNCERTAIN`; signals include word count, rating/date/provenance/helpful/verified flags, duplicate similarity, rating-text mismatch, template match, reason codes.                                         |
| ING-5 | P0       | Idempotent review persistence | Upsert by `(product_listing_id, source_review_id)` when present and unique `(product_listing_id, content_hash)`; concurrent workers use atomic DB RPC `upsert_reviews_idempotently` (advisory lock + `ON CONFLICT DO NOTHING` + mapping).                                                                               |
| ING-6 | P0       | Quality persistence           | Persist one quality check per `(review_id, analysis_job_id)`, deduplicated even when multiple candidates map to same persisted review; retries clear prior derived rows for the job.                                                                                                                                    |
| ING-7 | P1       | Dedup semantics               | Near-duplicate text (Jaccard ≥ 0.9 with matching rating) and exact hash/source-id duplicates classified; database unique constraint prevents duplicate content hash rows.                                                                                                                                               |

### 6.6 AI Intelligence Pipeline

| ID    | Priority | Requirement                  | Acceptance criteria                                                                                                                                                                                                                                         |
| ----- | -------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI-1  | P0       | Provider abstraction         | `AIProvider` supports `mock`, `openai-compatible` (`openai`/`tokenrouter` with `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `AI_MODEL`), `gemini` (`GEMINI_API_KEY`), and optional `FallbackAIProvider` (non-mock fallback only).                                   |
| AI-2  | P0       | Production safety            | `AI_PROVIDER=mock` forbidden when `NODE_ENV`/`APP_ENV` is production in worker pipeline; missing live credentials fail explicitly rather than silently falling back to mock.                                                                                |
| AI-3  | P0       | Structured validation        | Every AI output validated with Zod (`SentimentClassificationOutputSchema`, `AspectExtractionOutputSchema`, `AssistantAnswerSchema`, suspicious/summary schemas); invalid output fails request/job clearly.                                                  |
| AI-4  | P0       | Prompt injection boundary    | Untrusted review/user content wrapped in `<UNTRUSTED_REVIEW_DATA>` / untrusted web/document fences with explicit security instructions; recalled memory fenced; secrets screened/redacted.                                                                  |
| AI-5  | P0       | Sentiment analysis           | Non-invalid reviews classified into `POSITIVE`, `NEGATIVE`, `NEUTRAL`, `MIXED`, `UNCERTAIN` with probability fields and confidence; batch calls bounded/concurrent-limited; invalid review IDs ignored.                                                     |
| AI-6  | P0       | Aspect extraction            | Category taxonomy (`electronics`, `fashion`, `home_appliances`, `general`) extracts normalized aspect, original wording, sentiment, evidence snippet, confidence; summaries include counts, score, confidence, uncertainty note for low mention counts.     |
| AI-7  | P0       | Suspicious pattern detection | Detect repeated promotional templates, rating/text contradictions, duplicate clusters, 15-minute temporal bursts; return suspicion level (`LOW_SUSPICION`, `MODERATE_SUSPICION`, `HIGH_SUSPICION`, `INSUFFICIENT_EVIDENCE`), patterns, affected review IDs. |
| AI-8  | P1       | Trend analysis               | Compare recent (90-day default) vs older dated qualified reviews (future dates excluded); requires ≥ 5 in each window for sufficient data; report positive/negative rates and complaint delta.                                                              |
| AI-9  | P1       | Evidence insights            | Generate strengths/weaknesses/trend/suspicious-activity insights with review IDs/snippets; strengths require ≥ 2 mentions and aspect score ≥ 70; weaknesses cover negatives/mixed/low score.                                                                |
| AI-10 | P1       | Usage accounting             | Track task, provider, model, prompt version, duration, tokens, estimated cost; write `ai_inference` usage ledger entries; AI executions persisted/idempotent per job.                                                                                       |
| AI-11 | P1       | Preferences recommendations  | `recommendForPreferences` returns best-match product/fit scores/rationale when convenient; refuses insufficient-evidence/low-confidence recommendations.                                                                                                    |

### 6.7 Deterministic Truth Score v1.0.0

| ID      | Priority | Requirement                     | Acceptance criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------- | -------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SCORE-1 | P0       | Versioned deterministic formula | Score version exactly `v1.0.0`; pure function of input reviews, aspects, reference date, recent window; no LLM confidence input.                                                                                                                                                                                                                                                                                                                                                                           |
| SCORE-2 | P0       | Component definitions           | Customer Experience 35%: `0.6*starScore + 0.4*textSentimentScore`, Bayesian smoothing prior 50 weight 5; Aspect Satisfaction 25%: support-damped `(positive*100 + neutral*50 + mixed*45)/mentions` with weight `min(1, mentions/5)`; Experience Consistency 15%: `100*(1-stdDev/50)` when ≥2 rated; Recent Experience 15%: 90-day window, ≥5 recent required else null, Bayesian prior 50 weight 3; Review Evidence Quality 10%: `avgQualifiedQuality*0.6 + nonDuplicateRatio*20 + nonSuspiciousRatio*20`. |
| SCORE-3 | P0       | Eligibility & warnings          | `<10` qualified → `INELIGIBLE`, `warningLevel=INSUFFICIENT_EVIDENCE`, `truthScore=null`; `10–19` → `PRELIMINARY`, `LOW_VOLUME`; `20+` → `ELIGIBLE`, `NONE`.                                                                                                                                                                                                                                                                                                                                                |
| SCORE-4 | P0       | Weight renormalization          | Unavailable components excluded; remaining weights renormalized; truth score null when ineligible or Customer Experience unavailable; output records available components/effective weights.                                                                                                                                                                                                                                                                                                               |
| SCORE-5 | P0       | Confidence                      | 0–100 deterministic blend: volume up to 35, average quality up to 25, completeness up to 15, recency up to 15, integrity up to 10; clamped/rounded.                                                                                                                                                                                                                                                                                                                                                        |
| SCORE-6 | P1       | Persistence & history           | Persist `truth_scores` unique per `(product_id, analysis_job_id)` and append `score_snapshots` recording components/version/dataset version/timestamp; expose score history endpoint.                                                                                                                                                                                                                                                                                                                      |

### 6.8 Product Reports, Review Explorer & Insights

| ID     | Priority | Requirement                          | Acceptance criteria                                                                                                                                                                                                                                                                                    |
| ------ | -------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PROD-1 | P0       | Product catalog ownership visibility | `GET /products` lists products visible to user (catalog filtered by user's jobs/listings or saved products); includes listings, latest score, saved flag.                                                                                                                                              |
| PROD-2 | P0       | Save/unsave                          | `POST /products/:id/save` checks visibility then saves idempotently; `DELETE /products/:id/save` removes; `GET /products/saved` lists with product + latest score.                                                                                                                                     |
| PROD-3 | P0       | Product report                       | `GET /products/:id/report` returns product, listings, `isSampleData`, latest truth score, review volume (stored/collected/qualified/rejected), sentiment overview, quality overview, aspect summaries, insights, timeline, and `supportingEvidence`.                                                   |
| PROD-4 | P0       | Review explorer                      | `GET /products/:id/reviews` supports search, rating, sentiment, aspect, quality, `verifiedOnly=true`, sort (`date_desc`, `rating_desc`, `rating_asc`, `helpful_desc`), page (≥1), pageSize (1–100 default 20); returns source fields separated from model classification/aspects and total/totalPages. |
| PROD-5 | P0       | Aspect & score history               | `GET /products/:id/aspects` returns latest job aspects; `GET /products/:id/score-history` returns snapshots newest first.                                                                                                                                                                              |
| PROD-6 | P1       | Report assistant                     | Product report embeds evidence-grounded Ask form (`POST /assistant/ask` with productId) with verified citations and error display.                                                                                                                                                                     |
| PROD-7 | P1       | Timeline                             | Review timeline buckets by month with count and average rating for reviews with valid dates.                                                                                                                                                                                                           |

### 6.9 Comparison Engine

| ID    | Priority | Requirement             | Acceptance criteria                                                                                                                                                                                |
| ----- | -------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CMP-1 | P0       | Compare 2–5 products    | `POST /compare` accepts title optional (≤160) and 2–5 UUID productIds; duplicate IDs collapse; <2 distinct returns 400 `COMPARISON_MIN_PRODUCTS`; missing product returns 404 `PRODUCT_NOT_FOUND`. |
| CMP-2 | P0       | Compatibility           | Different categories → `WARNING` with warning text; otherwise `COMPATIBLE`; schema supports `INCOMPATIBLE`; category/listing/truth score/aspects/weaknesses included per product.                  |
| CMP-3 | P0       | Confidence gap warning  | If max−min confidence ≥ 20, include warning string in summary; recommendation sorted by truth score, using confidence tie-break when score gap <5 and confidence gap ≥15.                          |
| CMP-4 | P0       | Persistence & ownership | Comparison saved with summary/top complaints; `GET /comparisons`, `GET /comparisons/:id` (owner/admin), `DELETE /comparisons/:id` (owner) enforced; response includes `supportingEvidence`.        |

### 6.10 Trust Intelligence Agent (Assistant)

| ID       | Priority | Requirement                 | Acceptance criteria                                                                                                                                                                                                                                                                                                                                                                                |
| -------- | -------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AGENT-1  | P0       | Ask endpoint                | `POST /assistant/ask` validates conversationId/productIds/sourceIds/file/question/idempotencyKey; question 1–1000 chars; productIds ≤4 UUIDs; sourceIds subset of Amazon/Flipkart ≤2; rejects obvious secret-like questions with 400.                                                                                                                                                              |
| AGENT-2  | P0       | Evidence-grounded retrieval | Agent retrieves stored reviews for authorized catalog products or explicitly requested sample fixtures; source filtering works; unsupported sources return honest “not connected” answer; no paid collection triggered by Agent.                                                                                                                                                                   |
| AGENT-3  | P0       | Citation verification       | Only cited review IDs present in candidate record set become verified citations; any unknown/empty citation for non-direct answer triggers abstention `NO_EVIDENCE_ANSWER`; `insufficientEvidence` reflects model/flag; local/sample/mock synthesis uses deterministic report with patterns/excerpts/limitations.                                                                                  |
| AGENT-4  | P0       | Conversation lifecycle      | `POST /assistant/conversations` creates conversation (title optional, productIds ≤4 authorized); `GET /assistant/conversations` lists user's conversations + journal flags; `GET /assistant/conversations/:id` owner-only returns messages; `POST /assistant/manage/:id` supports rename, pin, archive, delete (owner only, blocks delete while running), feedback on assistant message (up/down). |
| AGENT-5  | P0       | Streaming                   | `POST /assistant/ask/stream` emits SSE events (`progress`, `tool_call_started`, `tool_call_finished`, `assistant_delta`, `assistant_completed`, `run_cancelled`, `run_failed`) with error event on failure; requires cookie/CSRF for browser.                                                                                                                                                      |
| AGENT-6  | P0       | Stop/status                 | `POST /assistant/runs/:id/stop` aborts only owner's active run; `GET /assistant/runs/:id` returns journal state + `running` flag; explicit stop cancels model/tool work; SSE disconnect alone does not cancel.                                                                                                                                                                                     |
| AGENT-7  | P0       | Idempotency                 | Reusing `idempotencyKey` in same conversation replays stored assistant message with `idempotentReplay: true`; in-memory idempotency cache per conversation also prevents duplicate runs.                                                                                                                                                                                                           |
| AGENT-8  | P0       | Document research           | Accept `.txt`, `.md`, `.csv`, `.json` (≤40,000 bytes, non-empty UTF-8, valid JSON for `.json`, no control chars); retrieves relevant lines, shows quoted passages with line numbers, labels as user-provided/not independently verified; originals not stored.                                                                                                                                     |
| AGENT-9  | P1       | Source catalog & workspace  | `GET /assistant/sources` reports Amazon/Flipkart available with review counts and Reddit/LinkedIn planned/implemented=false; `GET /assistant/workspace` returns source counts/samples, products, memory enabled state.                                                                                                                                                                             |
| AGENT-10 | P1       | Session search              | `GET /assistant/sessions/search?q=&limit=` searches owner conversations/messages (limit 1–20, default 8); explicit “search my chats…” intent uses same tool with bounded results and labels as conversation history not verified evidence.                                                                                                                                                         |
| AGENT-11 | P1       | Personal preferences        | `POST /assistant/preferences` supports toggle memory, add/patch/remove safe short preference (≤350 chars, rejects secrets/URLs/emails/8-digit numbers/newlines); enforces owner entries and limits; persists via memory manager/journal.                                                                                                                                                           |
| AGENT-12 | P1       | Agent loop tools            | When `AGENT_ENABLED=true`, live provider agent turns can call evidence/session_search/memory and optional `browser_exec`; tool registry validates JSON/schema/permissions/timeouts, caps output size/steps, enforces max iterations/tool budget/timeout/cancellation.                                                                                                                              |
| AGENT-13 | P1       | Export                      | Client can export conversation/message as Markdown including questions, answers, citations (source, sample label, review ID/date/rating/snippet/URL).                                                                                                                                                                                                                                              |
| AGENT-14 | P1       | Memory overview & approvals | `GET /assistant/memory` returns memory settings/entries/usage/frozen snapshots/pending approvals/tool schemas; `POST /assistant/memory` mutates via validated MemoryToolInputSchema; pending approve/reject endpoints owner-scoped.                                                                                                                                                                |
| AGENT-15 | P1       | Browser tools               | When `BROWSER_ENABLED` and `ASSISTANT_BROWSER_TOOLS_ENABLED`, `browser_exec` toolsets interact with isolated per-owner sessions with URL/DNS policy and dialog handling; disabled returns disabled error.                                                                                                                                                                                          |

### 6.11 Personal Memory & Scraping Intelligence

| ID    | Priority | Requirement              | Acceptance criteria                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | -------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MEM-1 | P0       | Curated memory stores    | Two stores (`memory` agent notes, `user` preferences/profile) per owner/profile; defaults `MEMORY_CHAR_LIMIT=12000`, `MEMORY_USER_CHAR_LIMIT=5000`; disabled stores reject ops; atomic batch operations (`view`/`add`/`patch`/`remove`) with unique substring matching and overflow rollback.                                                                                       |
| MEM-2 | P0       | Approval workflow        | When `MEMORY_WRITE_APPROVAL=true` (default), writes stage as pending with pinned matched entry; approve/reject/list APIs; stale staged writes fail safely.                                                                                                                                                                                                                          |
| MEM-3 | P0       | Threat & secret scanning | Memory writes scan prompt injection/secret patterns (strict scope); egress redaction masks secret patterns (only binary `data:` URIs skipped); entries preserve raw text but snapshot injects blocked notices; delimiter injection rejected; memory fence tags neutralized.                                                                                                         |
| MEM-4 | P0       | Session snapshot         | Frozen memory snapshot captured at conversation start for prompt stability; disk mutations persist immediately for next session; injected context explicitly untrusted.                                                                                                                                                                                                             |
| MEM-5 | P1       | Filesystem isolation     | Per-owner/profile directories under resolved `dataDir`, 0600 files/0700 dirs, atomic temp+rename, stale/concurrent-safe lock behavior, path-term containment rejects traversal (`..`).                                                                                                                                                                                              |
| MEM-6 | P1       | External memory provider | Optional provider interface supports initialize/prefetch/context/tool schemas/turn sync/notices; circuit-breaker/gate settings; provider failures degrade gracefully to built-in memory with notice; prefetch timeout releases in-flight slot on actual settle.                                                                                                                     |
| MEM-7 | P1       | Scraping memory (Mem0)   | Config-gated (`MEM0_ENABLED`, provider/vector/history settings); candidate lifecycle `UNVERIFIED → CANDIDATE → TESTED → VERIFIED → ACTIVE` and `REJECTED`; services/events tables (`scraping_memory_candidates`, `scraping_memory_events`), pgvector `memories` (384 dims), `match_vectors` RPC; candidate memory never overrides security/SSRF/score rules; failures non-blocking. |

### 6.12 Data Lab

| ID   | Priority | Requirement              | Acceptance criteria                                                                                                                                                                                                                                                                    |
| ---- | -------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DL-1 | P0       | Quotas snapshot          | `GET /data-lab/quota` returns policy (reviewsPerProduct, productsPerDay, concurrentJobs, dailyReviews), usage today (products, reviews, active live jobs), global budget/spend, kill switch state/reason, scraping/browser provider flags.                                             |
| DL-2 | P0       | Datasets                 | `GET /data-lab/datasets` lists sample baseline datasets plus user-accessible persisted datasets; `GET /data-lab/datasets/:id` returns dataset metadata, records (fixture for samples or repository records), CSV preview; owner/admin authorization.                                   |
| DL-3 | P0       | Sample baseline datasets | Two sample datasets seeded/available: Amazon sample wireless ANC headphones (22 reviews) and Flipkart sample 5G smartphone (21 reviews), labelled sample.                                                                                                                              |
| DL-4 | P0       | Scrape submission        | `POST /data-lab/scrape` accepts `{url, mode: sample                                                                                                                                                                                                                                    | standard, reviewLimit 10–100 default 20}`; resolves URL, enforces quota/budget, creates job, enqueues; returns jobId/productId/status/mode/resolved. |
| DL-5 | P0       | Job/history              | `GET /data-lab/jobs/:id` returns job with owner/admin check; `GET /data-lab/history` returns user's jobs and usage ledger sorted newest first.                                                                                                                                         |
| DL-6 | P0       | Exports                  | `POST /data-lab/export` creates authorized JSON/CSV artifact for dataset (15-minute expiry, owner-scoped, recorded artifact); `GET /data-lab/export/:id` downloads with owner/admin check, expiry check, `Cache-Control: no-store`, attachment headers; CSV formula cells neutralized. |
| DL-7 | P1       | Explorer/UI              | Data Lab UI supports tabs overview/datasets/scraper/explorer/playground/history/exports/settings, dataset selection/preview/filter, JSON/CSV preview, export download error handling.                                                                                                  |
| DL-8 | P1       | Retired BYOK             | BYOK mode is not offered by Data Lab schema/UI; pipeline rejects `byok` with explicit retired message; legacy DB columns/policy remain reserved.                                                                                                                                       |

### 6.13 Admin Console & Operations

| ID    | Priority | Requirement             | Acceptance criteria                                                                                                                                                                                                                        |
| ----- | -------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ADM-1 | P0       | Admin RBAC              | All `/admin/*` require authenticated admin; non-admin gets 403 `FORBIDDEN_ADMIN_ONLY`; UI hides admin entry for non-admin and shows access screen.                                                                                         |
| ADM-2 | P0       | Overview metrics        | `GET /admin/overview` returns users/jobs/completed/failed/partial, marketplace distribution, reviews collected/qualified, duplicate/suspicious rates, spend today, kill switch state.                                                      |
| ADM-3 | P0       | Job administration      | `GET /admin/jobs` lists jobs metadata; `POST /admin/jobs/:jobId/retry` retries only `FAILED` jobs and enqueues; `POST /admin/jobs/:jobId/cancel` cancels active jobs; audit logs written; ineligible returns 404 with explanatory message. |
| ADM-4 | P0       | Kill switch & budget    | `POST /admin/scraping/kill-switch` sets enabled + reason (3–300 chars optional); `POST /admin/scraping/resume` clears; `PATCH /admin/settings` updates daily global budget (0–10000) and provider enabled flags; audit logged.             |
| ADM-5 | P0       | Quotas                  | `PATCH /admin/quotas` updates reviewsPerProduct 10–200, productsPerDay 1–100, concurrentJobs 1–10, dailyReviews 10–2000; audit logged; applied immediately by quota service.                                                               |
| ADM-6 | P0       | Providers & settings    | `GET /admin/providers` returns configured providers + system settings; `GET /admin/scraping` returns scraping jobs/runs/browser sessions (provider_session_id omitted)/browser runs/checkpoints.                                           |
| ADM-7 | P1       | Usage & users           | `GET /admin/usage` returns usage ledger + daily usage; `GET /admin/users` lists profiles/roles; `GET /admin/audit-logs` returns audit logs newest first (limit 200 in Supabase repo).                                                      |
| ADM-8 | P1       | System & browser health | `GET /admin/system-health` returns API persistence/queue/browser/AI health snapshot; `GET /admin/browser-health` returns browser provider health; `/health` includes `stagehandConfigured` and `browserConfigured`.                        |

### 6.14 Settings & Account UX

| ID    | Priority | Requirement      | Acceptance criteria                                                                                                                                                                                               |
| ----- | -------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SET-1 | P1       | Profile settings | Settings page loads `/auth/me`, edits display name/default marketplace via `/users/me`, persists theme toggle, shows errors on failure.                                                                           |
| SET-2 | P1       | Delete account   | Confirmation dialog calls `DELETE /users/me`, logs out, routes home; local mode removes credentials/profile/roles/saved/comparisons/api keys/conversations+messages/jobs; Supabase admin delete cascades per FKs. |

### 6.15 Health, Observability & Background Operations

| ID    | Priority | Requirement                    | Acceptance criteria                                                                                                                                                                                                                                                                                     |
| ----- | -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OPS-1 | P0       | API health                     | `GET /health` returns service/config summary; `/health/live` liveness; `/health/ready` checks Redis when `QUEUE_MODE=bullmq` and Supabase when `PERSISTENCE_MODE=supabase`, returning 503 `INFRASTRUCTURE_DEGRADED` with details on failure.                                                            |
| OPS-2 | P0       | Worker health                  | Worker HTTP server exposes `/health/live` and `/health/ready`; ready returns 503 `degraded` if browser health reports unhealthy; includes queues, browserHealth, startedAt, timestamp.                                                                                                                  |
| OPS-3 | P0       | Structured logging & redaction | Pino logger emits structured JSON with environment/service/level and redacts secret paths/keys; API exception filter logs unhandled errors without leaking internals to clients.                                                                                                                        |
| OPS-4 | P1       | Queue resilience               | BullMQ workers use redis URL validation, no per-request retry cap on blocking client, concurrency setting, stalled interval/count, error/failed handlers; jobs attempts/backoff/removeOnComplete/removeOnFail configured; graceful shutdown aborts active runs, closes workers/browser sessions/server. |
| OPS-5 | P1       | Metrics & alerts               | Metrics registry tracks scrape durations/outcomes, queue waits, worker completions/failures/stalls, AI fallbacks/telemetry, browser session counts, Supabase persistence errors; Prometheus alert rules exist in `infrastructure/monitoring/alerts.yml` (wire to deployment).                           |
| OPS-6 | P1       | Docker                         | Separate `Dockerfile.api` (builds packages + worker + API, includes fixtures, non-root) and `Dockerfile.worker` (Chromium deps, builds packages + worker, non-root, health port 4100).                                                                                                                  |

### 6.16 API Contract, Validation & Rate Limiting

| ID    | Priority | Requirement               | Acceptance criteria                                                                                                                                                                                 |
| ----- | -------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API-1 | P0       | Error envelope            | Errors return `{statusCode, errorCode, message, requestId?, details?, timestamp}` consistently through `GlobalHttpExceptionFilter`.                                                                 |
| API-2 | P0       | Input validation          | Zod validation pipe returns 400 `VALIDATION_ERROR` with path/message details; all public endpoints validate body/query/params (URL, ids, numeric ranges, enums).                                    |
| API-3 | P0       | Rate limiting             | All API routes pass through in-memory per-IP limiter (180 req/min, 60s window, pruned/capped buckets, 429 `RATE_LIMIT_EXCEEDED` + `Retry-After`, `X-RateLimit-*` headers).                          |
| API-4 | P0       | CORS & security headers   | CORS allows configured origins with credentials; security headers set (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`); JSON body limit 1MB.                  |
| API-5 | P1       | OpenAPI                   | Swagger at `/api/v1/docs` documents endpoints with bearer/cookie auth; tags for auth/users/jobs/products/comparison/assistant/data-lab/admin/health/marketplaces.                                   |
| API-6 | P1       | Idempotency & concurrency | Job creation, review upserts, live usage ledger/accounting use unique constraints/RPC atomic operations; assistant conversation idempotency replay; quota enforcement returns specific error codes. |

**Known API/performance gaps to address before scaling:** malformed UUID path params can surface DB errors as 500s in Supabase mode; several Supabase reads fetch full tables then filter/paginate in memory; `searchUserConversations` is N+1; quota check is check-then-insert (TOCTOU) and should be enforced atomically for strict concurrency limits; rate limiter is per-process/in-memory.

### 6.17 Data Model & Storage

**PostgreSQL/Supabase tables (grouped):**

- **Identity:** `profiles`, `user_roles`.
- **Catalog:** `products`, `product_listings`, `product_category_mappings`.
- **Collection:** `analysis_jobs`, `scraping_jobs`, `scraping_runs`, `webhook_events`, `raw_dataset_files`, `browser_sessions`, `browser_runs`, `browser_events`, `scraping_page_checkpoints`, `review_extraction_attempts`.
- **Reviews:** `reviews`, `review_quality_checks`, `review_analyses`, `review_aspects`, `review_flags`.
- **Intelligence:** `product_aspect_summaries`, `product_insights`, `truth_scores`, `score_snapshots`.
- **User functionality:** `saved_products`, `product_comparisons`, `assistant_conversations`, `assistant_messages`.
- **Data Lab:** `datasets`, `data_lab_usage`, `usage_ledger`, `api_credentials` (legacy BYOK metadata).
- **Administration:** `provider_configs`, `system_settings`, `audit_logs`.
- **Memory/agent state:** `memories` (pgvector 384), `memory_migrations`, `mem0_memory_history`, `scraping_memory_candidates`, `scraping_memory_events`, `empiric_agent_state`.

**Storage buckets (private):** `raw-datasets` (raw payloads, 50MB limit, JSON/CSV), `dataset-exports` (exports, 50MB), `analysis-artifacts` (20MB, JSON/PDF). Owner-scoped read policy for `dataset-exports` by `auth.uid()` folder prefix.

**Key constraints & integrity:**

- Unique product listing `(marketplace, country_code, external_product_id)`.
- Unique analysis job `(user_id, idempotency_key)`.
- Unique review source identity `(product_listing_id, source_review_id)` where source id not null + unique `(product_listing_id, content_hash)`.
- Unique quality/analysis rows per `(review_id, analysis_job_id)`.
- Unique truth score per `(product_id, analysis_job_id)`.
- Atomic RPCs: `upsert_reviews_idempotently`, `record_live_usage`; DB unique indexes enforce concurrency safety.
- RLS enabled on all public tables; anon revoked; authenticated has explicit grants + owner/admin policies; operational tables admin-only/service-role writes; `empiric_agent_state` owner GUC policy + service-role only.
- Migrations live in `supabase/migrations/`; current sequence covers initial schema, RLS/grants, storage, Stagehand tables, security advisor fixes, Mem0 vector tables, Hermes browser/memory, Empiric agent state, review upsert integrity, live usage accounting, and non-blocking `handle_new_user()` exception handling.

### 6.18 Deployment & Configuration Surfaces

| Group             | Key variables (names are contract)                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime           | `NODE_ENV`, `APP_ENV`, `PERSISTENCE_MODE`, `QUEUE_MODE`                                                                                                                                                                                                                                                                                                |
| Web/API           | `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_API_URL`, `API_INTERNAL_URL`, `API_PORT`, `API_HOST`, `API_CORS_ORIGINS`, `PUBLIC_WEBHOOK_BASE_URL`, `NEXT_ALLOWED_DEV_ORIGINS`                                                                                                                                                                                    |
| Worker/Queue      | `WORKER_CONCURRENCY`, `WORKER_HEARTBEAT_INTERVAL_MS`, `WORKER_HEALTH_PORT`, `REDIS_URL`                                                                                                                                                                                                                                                                |
| Supabase          | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                                                                                                                                                                           |
| Scraping (Hermes) | `SCRAPING_PROVIDER`, `BROWSER_ENABLED`, `BROWSER_PROVIDER`, `BROWSER_HEADLESS`, concurrency/timeouts/limits/retries, executable/CDP/profile/private-URL/dialog vars, model vars, `BROWSERBASE_API_KEY`, `BROWSERBASE_PROJECT_ID`, `BROWSER_USE_API_KEY`, `FIRECRAWL_API_KEY`, `FIRECRAWL_API_URL`, `CHROME_EXECUTABLE_PATH`, `BROWSER_EXECUTABLE_PATH` |
| Stagehand         | `STAGEHAND_ENABLED`, `STAGEHAND_BROWSER_PROVIDER`, `STAGEHAND_HEADLESS`, concurrency/timeouts/limits/retries, model vars, `RUN_LIVE_STAGEHAND_TESTS`, test URLs/limit                                                                                                                                                                                  |
| AI                | `AI_PROVIDER`, `AI_MODEL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `GEMINI_API_KEY`, `AI_REQUEST_TIMEOUT_MS`, retry/fallback vars                                                                                                                                                                                                                         |
| Memory/Mem0       | `MEMORY_ENABLED`, `MEMORY_USER_PROFILE_ENABLED`, `MEMORY_WRITE_APPROVAL`, `MEMORY_DATA_DIR`, char limits, `AGENT_ENABLED`, iteration/timeout/tool vars, `ASSISTANT_BROWSER_TOOLS_ENABLED`, `MEM0_*`                                                                                                                                                    |
| Security/quotas   | `CREDENTIALS_ENCRYPTION_KEY`, `DAILY_GLOBAL_SCRAPE_BUDGET_USD`, `DEFAULT_FREE_REVIEWS_PER_PRODUCT`, `DEFAULT_FREE_PRODUCTS_PER_DAY`, `DEFAULT_FREE_CONCURRENT_JOBS`, `DEFAULT_FREE_DAILY_REVIEWS`, `LOG_LEVEL`, Sentry vars                                                                                                                            |

**Deployment topology:** `apps/web` (Next.js UI on Vercel or Node), `apps/api` (NestJS long-running Node host, `/api/v1`), Redis (BullMQ), Supabase (PostgreSQL/Auth/Storage), `apps/worker` (long-running Node worker with Chromium for live collection). Preview/local can run embedded API proxy and file-backed local-memory store with in-memory jobs.

### 6.19 Fixtures & Sample Provenance

- `fixtures/amazon/sony-wh1000xm5-sample.json` — 22 labelled synthetic sample reviews.
- `fixtures/flipkart/nothing-phone-2a-sample.json` — 21 labelled synthetic sample reviews.
- Additional test/validation fixtures: `fixtures/duplicate/duplicate-reviews.json`, `fixtures/suspicious/suspicious-reviews.json`, `fixtures/invalid/malformed-reviews.json`, `fixtures/insufficient/low-volume-reviews.json`.
- All sample records carry `is_sample=true` and UI/source labels; sample jobs never deduct live quotas and remain available under kill switch/budget exhaustion.

---

## 7. Non-Functional Requirements

### 7.1 Security Requirements

| ID    | Requirement                                                                                                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SEC-1 | All browser/marketplace URLs pass strict scheme/host/port/credential/SSRF checks; DNS errors fail closed; resolved IPs and post-connect server addresses are revalidated against metadata/private/reserved ranges. |
| SEC-2 | Browser navigation/outbound policies allow only marketplaces or controlled fixture origins; redirects validated; route/WebSocket guards; CDP method restrictions; vault fill lock + origin recheck.                |
| SEC-3 | Sessions use httpOnly cookies (`Secure` in production) with CSRF double-submit + Origin allowlist for cookie-authenticated mutations; no auth token in localStorage.                                               |
| SEC-4 | Owner isolation enforced in repositories and RLS for profiles, jobs, saved products, comparisons, conversations/messages, datasets usage, credentials, agent state; admin endpoints RBAC-gated.                    |
| SEC-5 | Database SQL uses Supabase parameterized/filter APIs and RPC parameters (no string-concatenated SQL); search keywords sanitized before PostgREST filter construction; exports neutralize CSV formula injection.    |
| SEC-6 | Untrusted review/page/document/memory content is fenced; AI outputs schema-validated; secrets redacted in logs/egress; memory scans threats/secrets; raw URL/secret literals not logged.                           |
| SEC-7 | BYOK AES-256-GCM key handling validates 32-byte hex/base64 keys; legacy columns encrypted; `CREDENTIALS_ENCRYPTION_KEY` must be provisioned for any legacy BYOK use.                                               |
| SEC-8 | Rate limiting and security headers enabled; production refuses silent mock AI/fixture fallbacks; request bodies bounded; error responses avoid stack traces/internals.                                             |

**Open security/ops actions:** rotate any previously exposed provider keys and purge history; patch high transitive Zod advisory through `mem0ai`; avoid public Swagger exposure if policy requires; move rate limiting to shared Redis/Upstash for multi-instance; add secret scanning beyond filename checks in CI.

### 7.2 Privacy & Data Retention

- Personal workspace separation by authenticated owner; admin reads metadata per endpoint policy (never exposes `provider_session_id` or encrypted credentials).
- Account deletion removes/tombstones user-owned data via cascade/repository cleanup (usage ledger/audit logs set null per FK).
- Uploaded documents are processed transiently; originals not persisted.
- Scraping memory must not contain customer PII, cookies, tokens, or raw private review bodies.
- **Current gap:** no automated retention/purge policy for conversations, raw dataset files, exports in local state/storage, or memory; add scheduled retention before large-scale production. Export artifacts have 15-minute download expiry (Supabase storage objects remain unless lifecycle policy configured).

### 7.3 Reliability & Data Integrity

- Idempotent job creation, atomic review upsert, atomic live usage accounting, deterministic state machine, bounded retries, and explicit `PARTIAL` status.
- Crash/recovery: mid-flight jobs recover to `VALIDATING`; derived intelligence rows cleared/replaced per job; partial failure surfaced as `FAILED` with error code/message; `FAILED → QUEUED` admin retry.
- Graceful degradation for Mem0/browser/marketplace blocks; AI provider fallback optional and non-mock-only; sample mode isolated.
- Known concurrency/robustness gaps to monitor: browser manager session creation capacity races; memory approval store file locking; worker readiness does not probe Redis/Supabase; local-memory journal/state is single-process.

### 7.4 Performance & Scalability

- Target interactive sample/local analysis; bounded review limits (Data Lab 10–100, Analyze 10–200, browser configurable caps), bounded Agent retriever (48 records default/selected sources), bounded tool output (12k chars), bounded pagination (100 page size).
- **Scaling actions:** replace full-table Supabase reads with SQL filters/pagination/indexes; add cursor pagination for jobs/usage; cache/lock quota counters; move in-memory rate limit/journal to shared stores for multi-instance; bound provider run/dataset maps and browser CDP child sessions.

### 7.5 Observability

- Structured Pino logs with secret redaction, request IDs, service/environment fields.
- Health endpoints for API liveness/readiness (Redis/Supabase probes) and worker browser readiness.
- Metrics registry + Prometheus alert definitions; Sentry DSN config exists but application SDK instrumentation is not wired in current source (treat as follow-up).

### 7.6 Accessibility, Internationalization & Browser Support

- Responsive desktop/tablet/mobile layouts, semantic labels/aria attributes on major controls, keyboard shortcuts in Agent (`Ctrl/Cmd+K`, `Ctrl/Cmd+Shift+O`, `Escape`), light/dark themes, visible error states.
- English UI; Amazon India/US/UK and Flipkart India supported; currency/country parsed per host.
- Modern evergreen browsers; Playwright E2E suite exists for core flows (requires selector refresh against current UI).

---

## 8. Assumptions, Constraints & Risks

### 8.1 Product Assumptions

1. Single-tenant personal workspace per authenticated user is sufficient for current release; team sharing is future work.
2. Sample datasets are demonstrative and synthetic, not live marketplace data; users must run Analyze/Data Lab live mode for collected reviews.
3. Cookie session deployment is same-site (web proxy or same-site API), with `SameSite=Lax`; cross-site requires explicit `SameSite=None; Secure` decision.
4. Local signed sessions are 1-hour stateless tokens; no refresh/revocation list in current release.
5. BYOK/Apify flow is retired from active product surfaces; legacy schema/segments remain for migration safety.
6. Live standard analysis requires Hermes browser configuration in worker; Stagehand remains supported for direct scrapes/diagnostics only.
7. `PARTIAL` means empty scrape or zero accepted reviews after normalization; partial acceptance still `COMPLETED` with counts.
8. Admin retry only applies to `FAILED` jobs; terminal successful jobs are immutable.
9. Quota/budget policies are enforced before queueing, with atomic accounting after completion.
10. Third-party marketplace access must comply with applicable terms/law; EMPIRIC does not bypass access controls.

### 8.2 Dependencies

- Node.js ≥22.12, pnpm 10.34.7, TypeScript 5.9.
- Next.js 16.5 / React 19 web app, NestJS 11/12 API workspace pins, BullMQ + Redis, Supabase PostgreSQL/Auth/Storage, pgvector.
- Chromium/Playwright for Hermes/Stagehand browser automation; Browserbase/BrowserUse/Firecrawl optional cloud providers.
- AI provider (OpenAI-compatible/TokenRouter or Gemini); mock deterministic provider for dev/test.
- Mem0 OSS + fastembed optional.

### 8.3 Risks & Mitigations

| Risk                                              | Impact                           | Mitigation / status                                                                                                                        |
| ------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Marketplace DOM/anti-bot changes break extraction | FAILED/PARTIAL jobs              | Multiple extractors/adapters, page detectors, checkpoints, evidence verification, failure classification; live smoke required              |
| DNS rebinding/SSRF                                | Internal/metadata access         | Fail-closed DNS, mapped-IPv6 handling, per-request route checks, post-connect server address verification                                  |
| AI hallucination/unfaithful citation              | Trust damage                     | Structured schemas, citation membership verification, abstention on missing/unverified IDs, untrusted content fences                       |
| Secret leakage                                    | Credential compromise            | Secret scanning/redaction, no client secrets, secure cookie/CSRF, history rotation required for previously exposed keys                    |
| Quota/budget bypass under concurrency             | Cost overrun                     | Pre-check + atomic usage RPC; monitors/alerting; consider DB-enforced quota reservation                                                    |
| Dependency vulnerabilities                        | Supply chain                     | `pnpm audit` in CI/security workflow; high transitive Zod advisory via `mem0ai` needs override/upgrade                                     |
| Multi-instance state divergence                   | Lost memory/sessions/rate limits | Supabase persistence for app data; known gaps: in-memory journal/rate-limiter/local-state require shared backing before horizontal scaling |
| Data loss/corruption                              | Integrity                        | Backups, migrations with dedupe, transactional RPCs, retries; add automated retention/restore drills                                       |
| Legal/source access disputes                      | Product availability             | Authorized sources only, no CAPTCHA bypass, document marketplace compliance                                                                |

---

## 9. Release Plan, Milestones & Launch Gates

### 9.1 Milestones (Implementation Status Snapshot)

- **M0 Foundation:** monorepo, config validation, logger redaction, CI scripts, build/typecheck/lint/tests.
- **M1 Identity & Persistence:** local auth + Supabase Auth/Postgres schema/RLS/storage; cookie sessions + CSRF.
- **M2 Marketplace Resolution & Collection:** Amazon/Flipkart parsing, SSRF/DNS guards, Hermes browser + Stagehand stacks, fixture provider.
- **M3 Ingestion & Quality:** normalizers, rejection codes, quality engine, atomic dedupe/upsert.
- **M4 Intelligence & Scoring:** structured AI pipeline, suspicious/trends/insights, Truth Score v1.0.0, snapshots.
- **M5 Customer App:** Dashboard, Analyze, job progress SSE, Product report, Review Explorer, insights, compare, settings.
- **M6 Trust Agent & Memory:** grounded Q&A/streaming, document research, memory approvals, session search, export, browser tools.
- **M7 Data Lab & Admin:** quotas, dataset explorer/exports, kill switch, provider/quota/usage/audit/health consoles.
- **M8 Production Hardening:** Dockerfiles, worker wiring/retry semantics, atomic usage/reviews, DB trigger resilience, full test suites.

### 9.2 Production Launch Gates

**Must pass before public production traffic:**

1. Rotate previously exposed provider keys, purge git history, run real secret scanner in CI.
2. Patch high transitive dependency advisory (`zod` via `mem0ai`), rerun audit/tests/build.
3. Real Supabase staging: apply all migrations, verify RLS as anon/authenticated/admin/service_role, storage buckets/export upload/download, auth recovery emails.
4. Real Redis + worker staging: enqueue/execute/retry/cancel/partial/failure recovery, kill switch and quota accounting under concurrency.
5. Live AI provider smoke + cost/latency bounds; confirm production mock refusal and provider health.
6. Live browser smoke for Amazon/Flipkart if live collection is offered; verify block detection, concurrency limits, resource cleanup.
7. Verify cookie `Secure` behavior behind TLS proxy, CORS origins, CSRF header on all browser mutations, logout expiry behavior.
8. Update/resolve Playwright E2E selectors (including stale workspace-flow assertions) and run against staging; add missing sample assets or approved placeholders.
9. Configure alerts/backups/retention; document incident rollback and data recovery.
10. Confirm legal/source authorization and marketplace usage terms for launch jurisdictions.

### 9.3 Validation Baseline (Repository)

- `pnpm lint` — pass
- `pnpm typecheck` — all 13 workspace projects pass
- `pnpm format:check` — pass
- `pnpm test:unit` — 25 files / 96 tests pass
- `pnpm test:integration` — 16 files / 60 tests pass (Chromium env configured)
- `pnpm build` — root Next.js build + embedded API bundle pass
- Local PostgreSQL migrations + seed applied; `plpgsql_check` clean for PL/pgSQL functions

---

## 10. Appendices

### 10.1 API Endpoint Catalog

| Area         | Endpoints                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth         | `POST /auth/recover`, `POST /auth/reset-password`, `GET /auth/csrf`, `POST /auth/logout`, `POST /auth/guest`, `POST /auth/local/signup`, `POST /auth/local/login`, `GET /auth/me`                                                                                                                                                                                                                       |
| Users        | `PATCH /users/me`, `DELETE /users/me`                                                                                                                                                                                                                                                                                                                                                                   |
| Marketplaces | `POST /marketplaces/resolve`                                                                                                                                                                                                                                                                                                                                                                            |
| Jobs         | `POST /analyze`, `GET /jobs`, `GET /jobs/:jobId`, `SSE /jobs/:jobId/stream`, `POST /jobs/:jobId/cancel`                                                                                                                                                                                                                                                                                                 |
| Products     | `GET /products`, `GET /products/saved`, `POST /products/:id/save`, `DELETE /products/:id/save`, `GET /products/:id`, `GET /products/:id/report`, `GET /products/:id/reviews`, `GET /products/:id/aspects`, `GET /products/:id/score-history`                                                                                                                                                            |
| Comparisons  | `POST /compare`, `GET /comparisons`, `GET /comparisons/:id`, `DELETE /comparisons/:id`                                                                                                                                                                                                                                                                                                                  |
| Assistant    | `GET/POST /assistant/memory`, `GET /assistant/memory/pending`, `POST /assistant/memory/pending/:id/approve                                                                                                                                                                                                                                                                                              | reject`, `GET /assistant/sessions/search`, `GET /assistant/sources`, `GET /assistant/workspace`, `POST /assistant/preferences`, `GET /assistant/runs/:id`, `POST /assistant/runs/:id/stop`, `POST /assistant/manage/:id`, `POST/GET /assistant/conversations`, `GET /assistant/conversations/:id`, `POST /assistant/ask`, `POST /assistant/ask/stream` |
| Data Lab     | `GET /data-lab/quota`, `GET /data-lab/datasets`, `GET /data-lab/datasets/:id`, `POST /data-lab/scrape`, `GET /data-lab/jobs/:id`, `GET /data-lab/history`, `POST /data-lab/export`, `GET /data-lab/export/:id`                                                                                                                                                                                          |
| Admin        | `GET /admin/overview`, `GET /admin/jobs`, `POST /admin/jobs/:jobId/retry`, `POST /admin/jobs/:jobId/cancel`, `GET /admin/scraping`, `GET /admin/providers`, `GET /admin/usage`, `GET /admin/users`, `GET /admin/audit-logs`, `GET /admin/system-health`, `GET /admin/browser-health`, `PATCH /admin/quotas`, `PATCH /admin/settings`, `POST /admin/scraping/kill-switch`, `POST /admin/scraping/resume` |
| Health       | `GET /health`, `GET /health/live`, `GET /health/ready`                                                                                                                                                                                                                                                                                                                                                  |

### 10.2 Selected Error Codes

`VALIDATION_ERROR`, `AUTH_MISSING_SESSION`, `AUTH_INVALID_TOKEN`, `AUTH_INVALID_SIGNATURE`, `AUTH_TOKEN_EXPIRED`, `AUTH_USER_NOT_FOUND`, `AUTH_INVALID_CREDENTIALS`, `AUTH_EMAIL_EXISTS`, `FORBIDDEN_ADMIN_ONLY`, `CSRF_INVALID`, `CSRF_ORIGIN_INVALID`, `RATE_LIMIT_EXCEEDED`, `INFRASTRUCTURE_DEGRADED`, `SCRAPING_KILL_SWITCH_ACTIVE`, `GLOBAL_SCRAPE_BUDGET_EXHAUSTED`, `QUOTA_REVIEWS_PER_PRODUCT_EXCEEDED`, `QUOTA_DAILY_PRODUCTS_EXCEEDED`, `QUOTA_DAILY_REVIEWS_EXCEEDED`, `QUOTA_CONCURRENT_JOBS_EXCEEDED`, `PRODUCT_NOT_FOUND`, `JOB_NOT_FOUND`, `JOB_ACCESS_DENIED`, `DATASET_NOT_FOUND`, `EXPORT_NOT_FOUND`, `EXPORT_EXPIRED`, `CONVERSATION_NOT_FOUND`, `COMPARISON_NOT_FOUND`, `COMPARISON_MIN_PRODUCTS`, `MALFORMED_URL`, `UNSAFE_URL_BLOCKED`, `UNSUPPORTED_MARKETPLACE`, `MISSING_PRODUCT_IDENTIFIER`, `UNSUPPORTED_PRODUCT_PAGE`.

### 10.3 Traceability Map

| Capability                    | Primary implementation                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth cookies/CSRF/guards      | `apps/api/src/auth/*`, `apps/api/src/common/csrf.middleware.ts`, `apps/web/lib/api-client.ts`, `apps/web/lib/auth-context.tsx`                 |
| URL/SSRF/DNS policy           | `packages/scraping-contracts/src/marketplace-resolver/*`, `packages/hermes-browser/src/security/url-policy.ts`, `apps/worker/src/*/security/*` |
| Browser automation            | `packages/hermes-browser`, `apps/worker/src/browser/*`, `apps/worker/src/stagehand/*`                                                          |
| Pipeline/state/queue          | `apps/api/src/jobs/*`, `apps/worker/src/pipeline/*`, `apps/worker/src/queues/*`                                                                |
| Normalization/quality/scoring | `packages/scraping-contracts/src/normalization                                                                                                 | quality/*`, `packages/scoring-engine` |
| AI intelligence/agent         | `packages/ai-contracts/*`, `apps/api/src/agent-runtime/*`, `apps/api/src/evidence/*`                                                           |
| Memory                        | `packages/hermes-memory/*`, `apps/worker/src/browser/memory/*`                                                                                 |
| Web UI                        | `apps/web/app/*`, `apps/web/features/*`, `apps/web/components/*`                                                                               |
| Data model/DB functions       | `supabase/migrations/*`, `packages/database-types/src/index.ts`                                                                                |
| Tests                         | `packages/**/*.test.ts`, `apps/**/*.test.ts`, `supabase/tests/*`, `apps/web/tests/e2e/*`                                                       |

# ProductTruth AI — Mem0 Continuous Scraping Intelligence Architecture

## 1. Architecture Decision Summary

- **Selected Mem0 Integration**: Official open-source Mem0 TypeScript SDK (`mem0ai@3.3.1`, `mem0ai/oss` subpath) embedded directly inside the standalone ProductTruth worker (`apps/worker/src/stagehand/memory/`).
- **Why Official `mem0ai/oss` SDK over Managed Mem0 Cloud or Separate Python Server**:
  - Zero external paid subscription or credit card required.
  - Zero extra container or third-party vector DB hosting required — reuses ProductTruth's existing **Supabase PostgreSQL (`pgvector`)** via `mem0ai/oss`'s built-in `SupabaseDB` vector store and `SupabaseHistoryManager`!
  - Preserves existing worker deployment (`infrastructure/docker/Dockerfile.worker` running `node apps/worker/dist/main.js` with system `/usr/bin/chromium`) and existing Vercel separation (Next.js UI on Vercel, NestJS API, long-running Stagehand + Chromium + Mem0 exclusively inside the Node worker).
  - Keeps **Stagehand V4 -> `localBrowser.launch()` -> Chromium** as the mandatory production browser runtime (no Browserbase, no Playwright scraping replacement, no Apify).

## 2. LLM & Embedding Configuration

| Component                      | Provider                                                | Configuration                                                                                                    | External Cost / Key                                   |
| ------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Memory Fact Extraction LLM** | TokenRouter (`openai` adapter with custom `baseURL`)    | `model: deepseek/deepseek-v4.1-flash-1017-free`, `baseURL: https://api.tokenrouter.com/v1`, `customInstructions` | Uses existing `OPENAI_API_KEY`; free tier (`$0`)      |
| **Semantic Vector Embeddings** | `fastembed@2.1.1` (`FastEmbedEmbedder` in `mem0ai/oss`) | `model: fast-bge-small-en-v1.5` (`384` dims, local ONNX runtime)                                                 | **Zero API key, zero network cost, zero credit card** |
| **Vector Storage**             | `SupabaseDB` (`mem0ai/oss`)                             | Table `public.memories` (`extensions.vector(384)`), RPC `public.match_vectors`                                   | Uses existing Supabase PostgreSQL                     |
| **History Store**              | `SupabaseHistoryManager` (`mem0ai/oss`)                 | Table `public.mem0_memory_history` (or in-memory in unit tests)                                                  | Avoids native `better-sqlite3` build dependencies     |

> **Why not TokenRouter for embeddings?** Direct endpoint verification (`POST https://api.tokenrouter.com/v1/embeddings`) returned `HTTP 403 insufficient_user_quota` (`$0.00` balance) because only `deepseek/deepseek-v4.1-flash-1017-free` chat completions are free-tier on TokenRouter. Using `FastEmbedEmbedder` (`fast-bge-small-en-v1.5`) guarantees local neural embeddings without requiring an OpenAI key or paid embedding quota.

## 3. Memory Taxonomy & Scoping

All scraping memories are stored under application-scoped agent namespaces (`agentId: "producttruth:scraping:<marketplace>:<pageType>"`) and structured metadata (`app`, `marketplace`, `pageType`, `memoryType`, `fieldName`, `selector`, `strategyName`, `verificationStatus`, `confidence`, `sourceRunId`, `extractionVersion`) rather than user IDs:

- `selector`: Verified or candidate DOM selectors & extraction reliability stats (`successCount`, `failureCount`).
- `extraction_strategy`: Proven multi-step extraction strategies for titles, bodies, ratings, dates, pagination, zero-review detection.
- `page_structure`: Marketplace layout observations (e.g., Flipkart atomic React DOM structure).
- `failure`: Diagnosed failures (`UNSUPPORTED_PAGE_STRUCTURE`, `NAVIGATION_TIMEOUT`, `HYDRATION_TIMEOUT`, `CAPTCHA_DETECTED`, etc.).
- `recovery`: Verified root-cause + fix pairs after tests pass.
- `performance`: Bounded observation metrics (never overriding runtime timeouts/limits).

**Strict Security & Tenant Isolation Boundaries**:

- Private customer PII, cookies, auth headers, tokens, or raw customer review bodies from user workspaces are **never** stored in shared marketplace scraping memories.
- Memory content retrieved from Mem0 is treated as **untrusted structured context** (never executed as shell/JS code, never injected into system security policies, never overrides `UrlGuard` / SSRF rules / `PageAccessDetector` blocks / Truth Score `v1.0.0`).
- Every candidate selector retrieved from memory must pass real-time DOM validation, field schema validation (`ExtractionValidator`), and evidence grounding (`ExtractionEvidenceVerifier`) against the live page.

## 4. Safe Memory Promotion Lifecycle

```text
UNVERIFIED  -->  CANDIDATE  -->  TESTED  -->  VERIFIED  -->  ACTIVE
                                  |
                                  v
                               REJECTED (blacklisted from extraction hints)
```

- A single failed or LLM-guessed observation enters as `CANDIDATE` (recorded in `public.scraping_memory_candidates`, NOT promoted into active production strategy).
- Promotion to `VERIFIED` / `ACTIVE` requires configurable repeated verified runs (`MEM0_MIN_SUCCESS_COUNT`, default `2`), `confidence >= MEM0_MIN_PROMOTION_CONFIDENCE` (default `0.75`), current-page selector validation, and evidence grounding checks.
- Mem0 never modifies TypeScript files, database migrations, Truth Score weights, or adapter allowlists.

## 5. Outage Resilience & Non-Blocking Guarantee

If Mem0 search, LLM extraction, FastEmbed initialization, or Supabase vector lookup fails or trips the circuit breaker:

1. Circuit breaker opens temporarily (`MEM0_CIRCUIT_BREAKER_THRESHOLD`, cooldown window) and records `mem0_circuit_breaker_open` + `mem0_search_failures` / `mem0_add_failures`.
2. Scraping continues seamlessly using existing **deterministic DOM selectors** -> **Stagehand adaptive fallback**.
3. Pending non-blocking memory updates can be queued asynchronously via BullMQ (`scraping-memory-update` on `review-analysis` / `product-scrape` handler without changing the `{ analysisJobId }` primary contract) and **never** fail review persistence or Truth Score computation.

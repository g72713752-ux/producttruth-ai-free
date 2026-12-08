# Service Boundaries

- **Frontend (`apps/web`)**: Next.js App Router SaaS UI. Never holds `SUPABASE_SECRET_KEY`, `APIFY_API_TOKEN`, or LLM API keys. Talks exclusively to `/api/v1` and Supabase public auth.
- **API (`apps/api`)**: NestJS REST + OpenAPI server (`/api/v1/docs`), enforcing Zod validation, JWT authentication, RBAC (`AuthGuard` / `AdminGuard`), rate limiting, Data Lab quotas, and Apify webhook verification.
- **Worker (`apps/worker`)**: Independent BullMQ worker consuming the 8 processing queues (`product-scrape`, `review-ingestion`, `review-normalization`, `review-quality`, `review-analysis`, `product-scoring`, `report-generation`, `data-export`) with stalled-job recovery and health heartbeat on `:4100/health/ready`.

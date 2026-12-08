# System Overview

ProductTruth AI is a three-tier monorepo platform (`apps/web`, `apps/api`, `apps/worker`) backed by shared TypeScript contracts (`packages/*`), Supabase PostgreSQL + Auth + Storage, Redis + BullMQ, provider-independent scraping (`ApifyScrapingProvider` / `FixtureScrapingProvider`), and provider-independent AI (`OpenAICompatibleAIProvider` / `GeminiAIProvider` / `MockAIProvider`).

## Core Data Separation

1. **Raw source review payloads**: Persisted with SHA-256 checksums and collection metadata (`raw_dataset_files`).
2. **Normalized reviews**: Canonical schema (`reviews`), keeping source fields strictly separate from model outputs.
3. **Quality classifications**: Deterministic checks (`review_quality_checks`: `QUALIFIED`, `LOW_INFORMATION`, `DUPLICATE`, `INVALID`, `SUSPICIOUS_PATTERN`, `UNCERTAIN`).
4. **AI analysis**: Schema-validated sentiment and aspect extractions (`review_analyses`, `review_aspects`).
5. **Deterministic Truth Score**: Versioned (`v1.0.0`) reproducible mathematical score (`truth_scores`, `score_snapshots`).

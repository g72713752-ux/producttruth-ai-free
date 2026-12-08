# Testing Strategy

- `pnpm test:unit`: Vitest unit tests covering config, validation, marketplace URL parsing/SSRF, normalizers, quality engine, providers, AI pipeline/injection defense, and deterministic Truth Score.
- `pnpm test:integration`: NestJS HTTP `supertest` integration tests + failure-injection tests + SQL migration/RLS verification.
- `pnpm test:e2e`: Playwright browser suite against compiled API (`:4000`) and Next.js (`:3000`).

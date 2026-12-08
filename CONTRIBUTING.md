# Contributing to ProductTruth AI

## Engineering Standards

1. **TypeScript strict mode**: Avoid `any`. Use Zod schemas at external boundaries.
2. **Evidence integrity**: Never fabricate reviews, ratings, or citations. Separate raw records, normalized reviews, deterministic statistics, and AI-generated outputs.
3. **Database changes**: Author every schema change as a forward PostgreSQL SQL migration under `supabase/migrations/` and update generated types.
4. **Testing**: Every feature requires unit tests and integration tests using mocked/fixture providers in CI.
5. **Security**: Never commit `.env` files, API tokens, or service-role keys.

## Local Workflow

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

# Stagehand SDK V4 Verification Notes

- **Installed Package**: `@browserbasehq/stagehand@4.5.0` inside `apps/worker/package.json`.
- **Workspace Zod Alignment**: Pinned `pnpm.overrides.zod = "4.6.7"` in root `package.json` so `@browserbasehq/stagehand` and workspace packages share a single Zod V4 instance for `stagehand.extract(instruction, schema, options)`.
- **Node.js Runtime**: Verified on `v22.12.0` (`localBrowser.launch`, `Stagehand.create`, `stagehand.browser.context`, `setDomainPolicy`, `page.goto`, locator extraction, `stagehand.close`, `browser.close`).
- **Verified V4 API Surface** (from `@browserbasehq/stagehand/dist/index.d.mts`):
  - Browser launch: `localBrowser.launch(...)` and `browserbase.launch(...)`.
  - Session creation: `Stagehand.create({ browser, model?, selfHeal, domSettleTimeoutMs, cache, logging })`.
  - Browser context & domain policy: `stagehand.browser.context` (accessible after `Stagehand.create`) and `context.setDomainPolicy({ allowedDomains, blockedDomains })` where `allowedDomains` expects hostname strings without ports.
  - LLM Token Usage: `result.metadata?.usage` exposes `{ inputTokens, outputTokens, reasoningTokens, cachedInputTokens, inferenceTimeMs }`.
- **Dual Output Build**: `apps/worker` builds ESM + CJS + DTS via `tsup` so both the ESM worker and CommonJS NestJS API (`@producttruth/worker/stagehand`) load identically.

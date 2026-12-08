# Stagehand Browser Lifecycle & Resource Management

## 1. Session Lifecycle States

Tracked by `BrowserSessionManager` and persisted in `public.browser_sessions`:
`CREATED` -> `STARTING` -> `READY` -> `NAVIGATING` -> `EXTRACTING` -> `CLOSING` -> `CLOSED` (or `FAILED` / `EXPIRED`).

## 2. Startup Sequence

1. Acquire concurrency slot via `BrowserResourceManager.waitForSlot(STAGEHAND_BROWSER_START_TIMEOUT_MS)`.
2. Launch browser via `BrowserFactory.createBrowser(config)`:
   - `STAGEHAND_BROWSER_PROVIDER=local`: resolves `CHROME_EXECUTABLE_PATH` (failing loudly if explicitly configured to a missing path) or auto-discovers Chromium/Chrome/Edge.
   - `STAGEHAND_BROWSER_PROVIDER=browserbase`: requires `BROWSERBASE_API_KEY`; refuses silent fallback to local Chromium.
3. Attach Stagehand via `StagehandFactory.createStagehand(browser, config)`.
4. Apply outbound `DomainPolicy` via `OutboundRequestPolicy.applyToContext(stagehand.browser.context, allowedFixtureHost)`.
5. Acquire active page via `activePage()` or `newPage()`.

## 3. Guaranteed Cleanup

- `ExtractionOrchestrator.run()` wraps execution in `try / finally`, calling `sessionManager.closeSession(sessionId, failureReason)`.
- `BrowserCleanupManager.closeSessionResources()` closes `stagehand.close()` then `browser.close()` safely inside nested `try/catch` blocks so cleanup errors never mask root causes.
- `resourceManager.releaseSlot()` always runs in `finally`, maintaining `activeCount === 0` after errors, CAPTCHAs, timeouts, or normal completion.

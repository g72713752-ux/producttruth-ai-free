# Stagehand Failure-Injection Findings & Fixes

During real Chromium failure-injection testing (`apps/worker/src/stagehand/tests/stagehand-failure.int.test.ts`), two subtle defects were uncovered and resolved:

1. **Duplicate-Page Pagination Loop (`extraction.fingerprint.ts`)**:
   - _Initial defect_: `computePageFingerprint` included `pageUrl` and `pageTitle`, causing identical review cards on `?page=2`..`?page=5` to generate distinct hashes and paginate all 5 pages.
   - _Fix_: Hash normalized `reviewSnippets` independently of URL/title whenever reviews exist, falling back to URL+title only on empty pages. Verified page loop terminates at `pageNumber = 2` with `checkpoints.length === 1`.
2. **Missing Explicit Chrome Binary Fallback (`browser.config.ts` & `browser-health.manager.ts`)**:
   - _Initial defect_: Setting an invalid `CHROME_EXECUTABLE_PATH` silently fell back to Playwright's Chromium binary.
   - _Fix_: Throw an explicit startup error whenever an explicitly configured `CHROME_EXECUTABLE_PATH` does not exist on disk, while guarding `BrowserHealthManager.check` so `/admin/browser-health` reports `{ healthy: false, message }` safely instead of throwing.
3. **Stagehand Context Ordering (`browser-session.manager.ts` & `outbound-request.policy.ts`)**:
   - _Initial defect_: Accessing `browser.context` before `Stagehand.create({ browser })` threw `Browser context is unavailable`, and passing `host:port` into `DomainPolicy.allowedDomains` threw `Allowed domain patterns must be domain-only values`.
   - _Fix_: Initialize `Stagehand.create` first, access `stagehand.browser.context`, and strip `:port` when constructing `DomainPolicy.allowedDomains`.

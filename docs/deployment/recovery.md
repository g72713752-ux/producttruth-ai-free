# Failure Recovery & Failure-Injection Matrix

| Scenario                             | Expected Behavior                             | Recovery Mechanism                   | Tested                |
| ------------------------------------ | --------------------------------------------- | ------------------------------------ | --------------------- |
| Invalid Apify webhook                | HTTP 401/400 rejected                         | No state mutation                    | Integration           |
| Duplicate Apify webhook              | HTTP 202 `deduplicated: true`                 | Unique `(provider, event_id)` check  | Integration           |
| User quota exceeded                  | HTTP 403 error code                           | Sample mode stays available          | Integration           |
| Global budget exhausted              | HTTP 403 `GLOBAL_SCRAPE_BUDGET_EXHAUSTED`     | Admin budget raise or next UTC day   | Integration           |
| Missing `CREDENTIALS_ENCRYPTION_KEY` | HTTP 503 `BYOK_ENCRYPTION_KEY_UNCONFIGURED`   | Plaintext never stored               | Integration           |
| Insufficient qualified reviews (<10) | `INELIGIBLE` + `truthScore: null`             | Re-run with larger dataset           | Integration           |
| Browser refresh during job           | Job state persisted server-side               | Polling/SSE resumes seamlessly       | Playwright E2E        |
| Worker crash / Redis stall           | BullMQ stalled-job recovery & bounded retries | `AdminController.retryJob` available | Architecture / Worker |

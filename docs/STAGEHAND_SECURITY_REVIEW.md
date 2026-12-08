# Stagehand Security Review

## 1. SSRF & Navigation Controls

- `UrlGuard.validateNavigationTarget()` blocks private IPv4/IPv6 ranges (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc/fd/fe80`), non-HTTP(S) schemes (`file://`, `javascript:`, `data:`), non-standard ports, URLs embedding `username:password`, and non-allowlisted domains.
- Controlled fixture test servers are only permitted when the caller explicitly passes `allowedFixtureOrigin`.
- `RedirectGuard.validateLandedUrl()` validates landed URLs after every navigation.
- `OutboundRequestPolicy.applyToContext()` enforces Stagehand `DomainPolicy` (`allowedDomains` + `blockedDomains: ['169.254.169.254', 'metadata.google.internal']`) directly on `BrowserContext`.

## 2. Anti-Bot, CAPTCHA & Login Compliance

- `PageAccessDetector.classify()` halts execution with `BLOCKED` status on CAPTCHA challenges, Cloudflare Turnstile/reCAPTCHA, HTTP 403/429, login walls, or cookie-consent blockers.
- ProductTruth AI never solves CAPTCHAs, never clicks through anti-bot gates, and never injects spoofed credentials.

## 3. Data & Secret Isolation

- Neither CDP endpoints, `provider_session_id`, `STAGEHAND_MODEL_API_KEY`, nor `BROWSERBASE_API_KEY` are returned in public API responses or admin API payloads (`AdminController.getScrapingMetadata` omits `provider_session_id`).
- PostgreSQL RLS policies (`20261208000004_stagehand_browser_scraping.sql`) restrict `browser_sessions`, `browser_runs`, `browser_events`, `scraping_page_checkpoints`, and `review_extraction_attempts` to admin/service roles only.

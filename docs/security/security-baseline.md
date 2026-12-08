# Security Baseline

- SSRF protection via strict marketplace host allowlist (`MarketplaceResolver`) blocking localhost, internal domains, private/IP literals, non-HTTP(S) schemes, and embedded credentials.
- Bearer token verification (`AuthGuard`), role gating (`AdminGuard`), owner-checked exports, AES-256-GCM BYOK encryption, Pino secret redaction, rate limiting (`RateLimitMiddleware`), and security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).

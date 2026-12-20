# ProductTruth web authentication and analysis

The web app calls `/api/v1` on its own origin by default. On a separate web/API deployment, set `API_INTERNAL_URL` at web build time to the trusted API origin without `/api/v1` (default: `http://127.0.0.1:4000`). Alternatively set `NEXT_PUBLIC_API_URL` to the public endpoint including `/api/v1` and configure CORS. Do not point hosted browsers at localhost.

Local mode is for single-process development. Profiles and salted scrypt verifiers are stored under the API working directory in `.local-data/producttruth-state.json`. Never publish this directory. Earlier builds kept credentials only in RAM; the missing passwords cannot be recovered. Use a fresh local test email after upgrading. Without a configured signing secret, restarting the API expires sessions but users can log back in. Local mode does not send email.

For Supabase, set `PERSISTENCE_MODE=supabase` and the server-side Supabase URL, publishable key and secret key. Configure the first `API_CORS_ORIGINS` entry to be the public web origin. Allow its `/forgot-password` redirect URL in Supabase, configure the confirmation and recovery email templates and test SMTP delivery before enabling public access. Supabase recovery uses the implicit flow. Only the publishable client is used for email and password authentication. Keep admin credentials server-side.

The landing page shows illustrative sample reports, not live marketplace statistics. The full sample analyzer uses the repository fixtures and scoring pipeline. Live analysis requires a configured Stagehand worker/browser; check `/api/v1/health` and verify provider and quota settings first. The web analyzer keeps submitted links through login and does not silently treat fixture data as a live scrape.

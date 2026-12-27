# Single-server preview

This branch adds a Next.js npm host to the application changes on `fix/producttruth-web-auth`. Use that feature branch for the original pnpm, separate API and worker deployment. This adapter targets local sample mode, not a distributed production server.

Use Node 22. Create a private `.env` with `DATABASE_URL` pointing at PostgreSQL for the Drizzle health endpoint. Run `npm ci`, `npm run build` and `npm start`. The Next build bundles the Nest controllers with decorator metadata. The server uses the resulting `.local-data/api.cjs` and serves `/api/v1` on the same origin. Keep that directory private and writable. The pages in `src/app` re-export the original screens from `apps/web`. The `public` symlink points at `apps/web/public`.

The preview uses fixture datasets, the mock AI provider, local file persistence and in-memory jobs. Live browser and worker infrastructure are not included in the preview runtime. For environment and recovery settings see [web authentication](docs/web-auth.md).

## Lightning Studio auto-start

`.lightning_studio/on_start.sh` launches `.local/bin/on-studio-start.sh`, which calls
`ensure-studio-services.sh`. For ProductTruth AI that script now delegates to
`scripts/studio-start.sh` (also available as `pnpm studio:start`). The bootstrap is
idempotent and restores the local runtime after a Studio restart:

1. Starts PostgreSQL, restores the configured `app_db` user/database, and bootstraps
   the `empiric_agent_state` journal table.
2. Starts the Apify actor clone service on `:8090`.
3. Installs Node dependencies from the local pnpm store if `node_modules` was cleared,
   and rebuilds workspace packages/build artifacts if missing.
4. Starts the production Next.js server on `:3000` and waits for the port.
5. Logs to `.local/state/producttruth-bootstrap.log`; the existing tunnel step starts
   cloudflared once `:3000` is listening.

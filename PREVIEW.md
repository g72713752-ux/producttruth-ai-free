# Single-server preview

This branch adds a Next.js npm host to the application changes on `fix/producttruth-web-auth`. Use that feature branch for the original pnpm, separate API and worker deployment. This adapter targets local sample mode, not a distributed production server.

Use Node 22. Create a private `.env` with `DATABASE_URL` pointing at PostgreSQL for the Drizzle health endpoint. Run `npm ci`, `npm run build` and `npm start`. The Next build bundles the Nest controllers with decorator metadata. The server uses the resulting `.local-data/api.cjs` and serves `/api/v1` on the same origin. Keep that directory private and writable. The pages in `src/app` re-export the original screens from `apps/web`. The `public` symlink points at `apps/web/public`.

The preview uses fixture datasets, the mock AI provider, local file persistence and in-memory jobs. Live browser and worker infrastructure are not included in the preview runtime. For environment and recovery settings see [web authentication](docs/web-auth.md).

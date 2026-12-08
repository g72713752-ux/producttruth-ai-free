# Staging Deployment Guide

1. Provision staging Supabase project and run `supabase db push` for `supabase/migrations/`.
2. Provision staging Redis with `noeviction` memory policy.
3. Deploy `apps/api` (`infrastructure/docker/Dockerfile.api`) and `apps/worker` (`infrastructure/docker/Dockerfile.worker`) with `PERSISTENCE_MODE=supabase` and `QUEUE_MODE=bullmq`.
4. Deploy `apps/web` to Vercel staging with `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.

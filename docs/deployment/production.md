# Production Deployment Guide

1. Require GitHub `production` environment approval before running `.github/workflows/production-deploy.yml`.
2. Separate production Supabase, Redis, Apify, AI, and Sentry credentials from staging/CI.
3. Verify `GET /api/v1/health/ready` on API and `GET /health/ready` on Worker before routing traffic.
4. Configure Prometheus/Sentry alerts from `infrastructure/monitoring/alerts.yml`.

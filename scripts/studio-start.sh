#!/usr/bin/env bash
# Idempotently ensure the ProductTruth AI local runtime after a Studio restart:
# PostgreSQL + app_db + journal schema, Apify actor service, Node dependencies,
# build artifacts, and the Next.js server on :3000.
set -u

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(dirname "$APP")"
ACTOR_DIR="$ROOT/apify-actor-clones-project"
STATE="$ROOT/.local/state"
LOG_FILE="$STATE/producttruth-bootstrap.log"
NODE22_BIN="$ROOT/.nvm/versions/node/v22.23.5/bin"
PY_BIN="/home/zeus/miniconda3/envs/cloudspace/bin/python"
[ -x "$PY_BIN" ] || PY_BIN="python3"

mkdir -p "$STATE"
export PATH="$NODE22_BIN:$ROOT/.local/bin:$ROOT/.nvm/versions/node/v24.24.0/bin:/home/zeus/miniconda3/envs/cloudspace/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

log() { echo "$(date -Is) $*" >> "$LOG_FILE"; }

port_up() {
  ss -ltnH "sport = :$1" 2>/dev/null | grep -q .
}

wait_port() {
  local port="$1" tries="${2:-30}"
  for _ in $(seq 1 "$tries"); do
    port_up "$port" && return 0
    sleep 1
  done
  return 1
}

# 1. PostgreSQL service + app_db + journal schema
if ! pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  log "starting PostgreSQL"
  sudo service postgresql start >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 && break
    sleep 1
  done
fi

if pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  APP_DIR="$APP" "$PY_BIN" - <<'PY' >> "$LOG_FILE" 2>&1 || true
import os
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlparse

app_dir = Path(os.environ.get("APP_DIR", "/teamspace/studios/this_studio/producttruth-ai-free"))
try:
    line = next(
        line.strip()
        for line in (app_dir / ".env").read_text().splitlines()
        if line.startswith("DATABASE_URL=")
    )
    url = urlparse(line.split("=", 1)[1].strip().strip('"').strip("'"))
    user = unquote(url.username or "postgres")
    password = unquote(url.password or "")
    dbname = url.path.lstrip("/") or "app_db"
    escaped = password.replace("'", "''")

    def psql(sql: str, db: str | None = None):
        cmd = ["sudo", "-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-Atqc", sql]
        if db:
            cmd.extend(["-d", db])
        return subprocess.run(cmd, text=True, capture_output=True)

    result = psql(f"ALTER USER \"{user}\" PASSWORD '{escaped}'")
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip()[:200])
    if psql(f"SELECT 1 FROM pg_database WHERE datname='{dbname}'").stdout.strip() != "1":
        created = subprocess.run(["sudo", "-u", "postgres", "createdb", dbname], text=True, capture_output=True)
        if created.returncode != 0:
            raise RuntimeError(created.stderr.strip()[:200])
    schema_sql = """
    CREATE TABLE IF NOT EXISTS public.empiric_agent_state (
      owner UUID NOT NULL,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      value JSONB NOT NULL,
      updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT empiric_agent_state_pkey PRIMARY KEY (owner, kind, key)
    );
    CREATE INDEX IF NOT EXISTS empiric_activity ON public.empiric_agent_state (owner, updated);
    ALTER TABLE public.empiric_agent_state ENABLE ROW LEVEL SECURITY;
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'empiric_agent_state' AND policyname = 'personal_workspace'
      ) THEN
        CREATE POLICY personal_workspace ON public.empiric_agent_state
          USING (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID)
          WITH CHECK (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID);
      END IF;
    END $$;
    """
    applied = subprocess.run(
        ["sudo", "-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-d", dbname],
        input=schema_sql,
        text=True,
        capture_output=True,
    )
    if applied.returncode != 0:
        raise RuntimeError(applied.stderr.strip()[:200])
    print("postgres bootstrap ok:", dbname)
except Exception as exc:
    print("postgres bootstrap failed:", exc)
PY
else
  log "WARNING: PostgreSQL not ready"
fi

# 2. Apify actor clone service on :8090
if ! port_up 8090; then
  log "starting Apify actor service on :8090"
  if [ -f "$ACTOR_DIR/server.py" ]; then
    (cd "$ACTOR_DIR" && setsid nohup "$PY_BIN" -m uvicorn server:app --host 0.0.0.0 --port 8090 \
      >> "$STATE/apify-actor.log" 2>&1 < /dev/null & echo $! > "$STATE/apify-actor.pid")
    wait_port 8090 25 || log "WARNING: actor service did not open :8090"
  else
    log "WARNING: actor project not found at $ACTOR_DIR"
  fi
fi

# 3. Node dependencies + build artifacts
if [ ! -d "$APP/node_modules" ] || [ ! -x "$APP/node_modules/.bin/next" ]; then
  log "installing ProductTruth AI node dependencies"
  (cd "$APP" && pnpm install --frozen-lockfile --offline >> "$LOG_FILE" 2>&1 || \
   pnpm install --frozen-lockfile --prefer-offline >> "$LOG_FILE" 2>&1) || \
    log "ERROR: pnpm install failed"
fi

if [ ! -f "$APP/packages/config/dist/index.js" ] || [ ! -f "$APP/packages/ai-contracts/dist/index.js" ]; then
  log "building workspace packages"
  (cd "$APP" && pnpm --filter "./packages/*" build >> "$LOG_FILE" 2>&1) || log "ERROR: package build failed"
fi

if [ ! -f "$APP/.next/BUILD_ID" ]; then
  log "building ProductTruth AI"
  (cd "$APP" && pnpm build >> "$LOG_FILE" 2>&1) || log "ERROR: pnpm build failed"
fi

if [ ! -f "$APP/.local-data/api.cjs" ]; then
  log "bundling embedded API"
  (cd "$APP" && node scripts/bundle-api.cjs >> "$LOG_FILE" 2>&1) || log "ERROR: bundle-api failed"
fi

# 4. Next.js web on :3000
if ! port_up 3000; then
  if [ -x "$APP/node_modules/.bin/next" ] && [ -f "$APP/.next/BUILD_ID" ]; then
    log "starting ProductTruth AI web on :3000"
    (cd "$APP" && NODE_ENV=production setsid nohup pnpm start >> "$STATE/producttruth-web.log" 2>&1 < /dev/null & echo $! > "$STATE/producttruth-web.pid")
    wait_port 3000 30 || log "WARNING: ProductTruth web did not open :3000"
  else
    log "ERROR: dependencies/build unavailable; cannot start web on :3000"
  fi
fi

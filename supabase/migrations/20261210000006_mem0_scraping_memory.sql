-- ProductTruth AI — Mem0 Continuous Scraping Intelligence Migration (Additive)
-- Enables pgvector in `extensions` schema and creates Mem0 + governance tables
-- cleanly without altering any existing ProductTruth AI tables or scoring logic.

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- 1. Official Mem0 SupabaseDB Vector Store table (384-dim for fast-bge-small-en-v1.5)
CREATE TABLE IF NOT EXISTS public.memories (
  id TEXT PRIMARY KEY,
  embedding extensions.vector(384) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_memories_metadata_gin
  ON public.memories USING GIN (metadata jsonb_path_ops);

CREATE INDEX IF NOT EXISTS idx_memories_embedding_hnsw
  ON public.memories USING hnsw (embedding extensions.vector_cosine_ops);

-- 2. Official Mem0 SupabaseDB migration identity & history tables
CREATE TABLE IF NOT EXISTS public.memory_migrations (
  user_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.mem0_memory_history (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  previous_value TEXT NULL,
  new_value TEXT NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_mem0_memory_history_memory_id
  ON public.mem0_memory_history (memory_id, created_at DESC);

-- 3. Vector similarity search RPC required by Mem0 SupabaseDB
CREATE OR REPLACE FUNCTION public.match_vectors(
  query_embedding extensions.vector(384),
  match_count INTEGER,
  filter JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  id TEXT,
  similarity DOUBLE PRECISION,
  metadata JSONB
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN QUERY
  SELECT
    t.id::TEXT,
    (1 - (t.embedding <=> query_embedding))::DOUBLE PRECISION AS similarity,
    t.metadata
  FROM public.memories AS t
  WHERE CASE
    WHEN filter IS NULL OR filter::TEXT = '{}'::TEXT THEN TRUE
    ELSE t.metadata @> filter
  END
  ORDER BY t.embedding <=> query_embedding
  LIMIT GREATEST(1, COALESCE(match_count, 5));
END;
$$;

-- 4. Application-owned Safe Memory Promotion & Lifecycle Governance Tables
CREATE TABLE IF NOT EXISTS public.scraping_memory_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  marketplace TEXT NOT NULL CHECK (marketplace IN ('amazon', 'flipkart')),
  page_type TEXT NOT NULL,
  memory_type TEXT NOT NULL CHECK (
    memory_type IN (
      'selector',
      'extraction_strategy',
      'failure',
      'recovery',
      'page_structure',
      'performance'
    )
  ),
  field_name TEXT NULL,
  selector TEXT NULL,
  strategy_name TEXT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  evidence_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_run_id TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0.3 CHECK (confidence >= 0 AND confidence <= 1),
  verification_status TEXT NOT NULL CHECK (
    verification_status IN ('UNVERIFIED', 'CANDIDATE', 'TESTED', 'VERIFIED', 'ACTIVE', 'REJECTED')
  ),
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  mem0_memory_id TEXT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  rejected_reason TEXT NULL,
  last_verified_at TIMESTAMPTZ NULL,
  promoted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scraping_memory_candidates_lookup
  ON public.scraping_memory_candidates (marketplace, verification_status, page_type, confidence DESC);

CREATE TABLE IF NOT EXISTS public.scraping_memory_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NULL REFERENCES public.scraping_memory_candidates(id) ON DELETE SET NULL,
  mem0_memory_id TEXT NULL,
  marketplace TEXT NOT NULL,
  page_type TEXT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'SEARCH',
      'ADD',
      'UPDATE',
      'DELETE',
      'CANDIDATE_CREATED',
      'VERIFIED',
      'PROMOTED',
      'REJECTED',
      'OUTCOME_RECORDED',
      'CIRCUIT_OPEN',
      'FAILURE'
    )
  ),
  source_run_id TEXT NULL,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  success BOOLEAN NOT NULL DEFAULT TRUE,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scraping_memory_events_recent
  ON public.scraping_memory_events (marketplace, event_type, created_at DESC);

-- 5. Strict Row-Level Security & Least-Privilege Grants
ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mem0_memory_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraping_memory_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scraping_memory_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "memories_admin_only" ON public.memories;
CREATE POLICY "memories_admin_only" ON public.memories
  FOR SELECT USING (internal.is_admin());

DROP POLICY IF EXISTS "memory_migrations_admin_only" ON public.memory_migrations;
CREATE POLICY "memory_migrations_admin_only" ON public.memory_migrations
  FOR SELECT USING (internal.is_admin());

DROP POLICY IF EXISTS "mem0_memory_history_admin_only" ON public.mem0_memory_history;
CREATE POLICY "mem0_memory_history_admin_only" ON public.mem0_memory_history
  FOR SELECT USING (internal.is_admin());

DROP POLICY IF EXISTS "scraping_memory_candidates_admin_only" ON public.scraping_memory_candidates;
CREATE POLICY "scraping_memory_candidates_admin_only" ON public.scraping_memory_candidates
  FOR SELECT USING (internal.is_admin());

DROP POLICY IF EXISTS "scraping_memory_events_admin_only" ON public.scraping_memory_events;
CREATE POLICY "scraping_memory_events_admin_only" ON public.scraping_memory_events
  FOR SELECT USING (internal.is_admin());

REVOKE ALL ON public.memories, public.memory_migrations, public.mem0_memory_history,
  public.scraping_memory_candidates, public.scraping_memory_events FROM anon;

GRANT SELECT ON public.memories, public.memory_migrations, public.mem0_memory_history,
  public.scraping_memory_candidates, public.scraping_memory_events TO authenticated;

GRANT ALL ON public.memories, public.memory_migrations, public.mem0_memory_history,
  public.scraping_memory_candidates, public.scraping_memory_events TO service_role;

REVOKE ALL ON FUNCTION public.match_vectors(extensions.vector(384), INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_vectors(extensions.vector(384), INTEGER, JSONB)
  TO authenticated, service_role;

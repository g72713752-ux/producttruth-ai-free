CREATE TABLE public.empiric_agent_state (
  owner UUID NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT empiric_agent_state_pkey PRIMARY KEY (owner, kind, key)
);

CREATE INDEX empiric_activity ON public.empiric_agent_state (owner, updated);

ALTER TABLE public.empiric_agent_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY personal_workspace ON public.empiric_agent_state
  USING (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID)
  WITH CHECK (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID);

REVOKE ALL ON TABLE public.empiric_agent_state FROM anon, authenticated;
GRANT ALL ON TABLE public.empiric_agent_state TO service_role;

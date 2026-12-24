import { db } from '@/db';
import { agentState as t } from '@/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { journal } from '../apps/api/src/agent-runtime/journal';

let schemaReady: Promise<void> | null = null;

/**
 * Ensures the supplemental journal table exists in the configured PostgreSQL
 * database before the embedded host reads/writes owner-scoped state.
 *
 * The Supabase migration remains the source of truth for managed deployments;
 * this idempotent bootstrap keeps fresh standalone preview databases working
 * without requiring a manual `drizzle-kit push` before first page load.
 */
export function ensureJournalSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS public.empiric_agent_state (
          owner UUID NOT NULL,
          kind TEXT NOT NULL,
          key TEXT NOT NULL,
          value JSONB NOT NULL,
          updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT empiric_agent_state_pkey PRIMARY KEY (owner, kind, key)
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS empiric_activity
          ON public.empiric_agent_state (owner, updated)
      `);
      await db.execute(sql`
        ALTER TABLE public.empiric_agent_state ENABLE ROW LEVEL SECURITY
      `);
      const existingPolicy = await db.execute(sql`
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'empiric_agent_state'
          AND policyname = 'personal_workspace'
        LIMIT 1
      `);
      const policyRows = (existingPolicy as unknown as { rows?: unknown[] }).rows ?? [];
      if (policyRows.length === 0) {
        await db.execute(sql`
          CREATE POLICY personal_workspace ON public.empiric_agent_state
            USING (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID)
            WITH CHECK (owner = NULLIF(current_setting('empiric.owner', true), '')::UUID)
        `);
      }
    })().catch((error: unknown) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

journal.read = async (owner, kind, key) => {
  await ensureJournalSchema();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('empiric.owner',${owner},true)`);
    const [row] = await tx
      .select()
      .from(t)
      .where(and(eq(t.owner, owner), eq(t.kind, kind), eq(t.key, key)));
    return row?.value ?? {};
  });
};

journal.write = async (owner, kind, key, value) => {
  await ensureJournalSchema();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('empiric.owner',${owner},true)`);
    await tx
      .insert(t)
      .values({ owner, kind, key, value })
      .onConflictDoUpdate({
        target: [t.owner, t.kind, t.key],
        set: { value, updated: new Date() },
      });
  });
};

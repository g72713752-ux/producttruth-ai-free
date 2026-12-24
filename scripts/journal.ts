import { db } from '@/db';
import { agentState as t } from '@/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { journal } from '../apps/api/src/agent-runtime/journal';
journal.read = (owner, kind, key) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('empiric.owner',${owner},true)`);
    const [row] = await tx
      .select()
      .from(t)
      .where(and(eq(t.owner, owner), eq(t.kind, kind), eq(t.key, key)));
    return row?.value ?? {};
  });
journal.write = (owner, kind, key, value) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('empiric.owner',${owner},true)`);
    await tx
      .insert(t)
      .values({ owner, kind, key, value })
      .onConflictDoUpdate({
        target: [t.owner, t.kind, t.key],
        set: { value, updated: new Date() },
      });
  });

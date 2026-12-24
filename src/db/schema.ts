import { pgTable, text, uuid, timestamp, jsonb, primaryKey, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { pgPolicy } from 'drizzle-orm/pg-core';
const owned = sql`owner = nullif(current_setting('empiric.owner', true),'')::uuid`;
export const agentState = pgTable(
  'empiric_agent_state',
  {
    owner: uuid().notNull(),
    kind: text().notNull(),
    key: text().notNull(),
    value: jsonb().$type<Record<string, unknown>>().notNull(),
    updated: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.owner, t.kind, t.key] }),
    index('empiric_activity').on(t.owner, t.updated),
    pgPolicy('personal_workspace', { using: owned, withCheck: owned }),
  ],
).enableRLS();

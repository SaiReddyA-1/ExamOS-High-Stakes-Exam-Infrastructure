import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { Envelope } from "@ph/contracts";
import { handleOnce, redis, type Tx } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { applyEvent } from "./apply.js";

const CONSUMER = "lookup.project";

/** The fact goes into the event log with its payload first (the source for a rebuild), then into the read models, in one transaction. */
export async function logAndApply(tx: Tx, env: Envelope, settings: LookupSettings): Promise<void> {
  await tx.execute(sql`
    insert into event_log (event_id, version, type, occurred_at, envelope, applied)
    values (${env.id}, ${env.version}, ${env.type}, ${env.occurredAt}, ${JSON.stringify(env)}::jsonb, false)
    on conflict do nothing`);
  await applyEvent(tx, env, settings);
  await tx.execute(sql`update event_log set applied = true where event_id = ${env.id}`);
}

/** Cached values that an event can make wrong. Only the candidate record: result entries are keyed by revision and never change. */
async function dropCaches(env: Envelope): Promise<void> {
  if (env.type !== "application.confirmed") return;
  const id = (env.payload as { candidateId?: string }).candidateId;
  if (typeof id === "string") await redis.del(`cand:${id}`).catch(() => undefined);
}

export function projectionHandler(db: NodePgDatabase, settings: LookupSettings): (env: Envelope) => Promise<void> {
  return async (env) => {
    await handleOnce(db, CONSUMER, env, (tx) => logAndApply(tx, env, settings));
    await dropCaches(env);
  };
}

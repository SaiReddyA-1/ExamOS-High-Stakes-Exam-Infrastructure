import { sql } from "drizzle-orm";
import type { Db } from "./client.js";

// Transaction-scoped advisory locks (released at commit or rollback). Namespaced by the first key.
const SHIFT_NS = 727100;
const GLOBAL_NS = 727101;
const GLOBAL = { pipelineTrigger: 1, revisions: 2, normalisation: 3 } as const;

/**
 * Key publishing takes the shift lock exclusively; sheet.read takes it shared. So a response is either committed
 * before a new key version's chunks are cut (and the chunks score it) or it sees the new version and scores it itself.
 */
export async function lockShift(tx: Db, shiftId: string, mode: "exclusive" | "shared"): Promise<void> {
  if (mode === "exclusive") await tx.execute(sql`select pg_advisory_xact_lock(${SHIFT_NS}, hashtext(${shiftId}))`);
  else await tx.execute(sql`select pg_advisory_xact_lock_shared(${SHIFT_NS}, hashtext(${shiftId}))`);
}

export async function lockGlobal(tx: Db, name: keyof typeof GLOBAL): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${GLOBAL_NS}, ${GLOBAL[name]})`);
}

/** Technical time (clock.realNow ms) as a timestamptz parameter, for sweeper bookkeeping. */
export const realTs = (ms: number) => sql`to_timestamp(${ms}::double precision / 1000.0)`;

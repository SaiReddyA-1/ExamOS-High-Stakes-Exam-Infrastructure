import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, conflict, currentTraceId, enqueue, logger } from "@ph/platform";
import { activeRunId, constraintOf, getSetting, rows, setSetting } from "../db/queries.js";

export const DRY_RUN_SETTING = "dry_run_next";
const DEFAULT_SEED = 0;

/**
 * Queues a full run: the run row and its job commit together. The partial unique index
 * uq_runs_one_active refuses a second queued or running run, whatever the number of API copies;
 * the refusal becomes 409 RUN_IN_PROGRESS naming the active run. A repeated Idempotency-Key
 * returns the run it created first.
 */
export async function startFullRun(db: NodePgDatabase, opts: { seed?: number; idempotencyKey?: string }): Promise<{ runId: string; created: boolean }> {
  if (opts.idempotencyKey !== undefined) {
    const prior = await rows<{ run_id: string; seed: number }>(db, sql`select run_id, seed from runs where idempotency_key = ${opts.idempotencyKey}`);
    if (prior[0] && prior[0].seed !== (opts.seed ?? DEFAULT_SEED)) {
      throw conflict("IDEMPOTENCY_KEY_REUSED", "this Idempotency-Key was used with a different body");
    }
    if (prior[0]) return { runId: prior[0].run_id, created: false };
  }
  const runId = randomUUID();
  try {
    await db.transaction(async (tx) => {
      const dryRun = await getSetting<boolean>(tx, DRY_RUN_SETTING, false);
      await tx.execute(sql`
        insert into runs (run_id, kind, seed, dry_run, idempotency_key, status, trace_id, created_at)
        values (${runId}, 'full', ${opts.seed ?? DEFAULT_SEED}, ${dryRun}, ${opts.idempotencyKey ?? null}, 'queued', ${currentTraceId()}, ${clock.iso()})`);
      if (dryRun) await setSetting(tx, DRY_RUN_SETTING, false);
      await enqueue(tx, "allocation.jobs", { kind: "full", runId });
    });
  } catch (err) {
    const name = constraintOf(err);
    if (name === "uq_runs_one_active") {
      const active = await activeRunId(db);
      throw conflict("RUN_IN_PROGRESS", "an allocation run is already queued or running", [{ runId: active ?? null }]);
    }
    if (name === "uq_runs_idempotency_key" && opts.idempotencyKey !== undefined) {
      // Two requests with one key raced; the other one won.
      return startFullRun(db, opts);
    }
    throw err;
  }
  logger.info({ runId, seed: opts.seed ?? DEFAULT_SEED }, "allocation run queued");
  return { runId, created: true };
}

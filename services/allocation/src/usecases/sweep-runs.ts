// Fails a run that is stuck in `running` (audit C2). A live worker holds the run row locked for the
// whole transaction, so a row that can be locked with SKIP LOCKED, claimed longer ago than the
// threshold, has no live handler. Failing it frees the one-active-run index.
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { logger } from "@ph/platform";
import { rows } from "../db/queries.js";
import { failRun } from "./run-full.js";

/** A 900,000 run holds its transaction for under the 900 s statement timeout; default is twice that. */
export const DEFAULT_STALE_RUN_SECONDS = 1800;
const SWEEP_EVERY_MS = 60_000;

export function staleRunSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.ALLOCATION_STALE_RUN_SECONDS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALE_RUN_SECONDS;
}

/** Returns the ids of the runs it failed. */
export async function sweepStaleRuns(db: NodePgDatabase, thresholdSeconds: number = staleRunSeconds()): Promise<string[]> {
  return db.transaction(async (tx) => {
    const stale = await rows<{ run_id: string }>(
      tx,
      sql`select run_id from runs
          where status = 'running' and claimed_at < now() - make_interval(secs => ${thresholdSeconds})
          for update skip locked`,
    );
    for (const r of stale) await failRun(tx, r.run_id, `stale: running for more than ${thresholdSeconds} seconds with no live worker`);
    return stale.map((r) => r.run_id);
  });
}

export function startStaleRunSweeper(db: NodePgDatabase): NodeJS.Timeout {
  const timer = setInterval(() => {
    sweepStaleRuns(db).catch((err: unknown) => logger.warn({ err: err instanceof Error ? err.message : String(err) }, "stale run sweep failed"));
  }, SWEEP_EVERY_MS);
  timer.unref();
  return timer;
}

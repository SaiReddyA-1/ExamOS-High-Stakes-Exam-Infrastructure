import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { conflict, logger } from "@ph/platform";
import { allocate } from "../domain/allocate.js";
import { inputHash, resultHash } from "../domain/hash.js";
import { activeHash, latestCompletedRun, loadInput } from "../db/queries.js";

/**
 * Recomputes the allocation from the current input with the last completed run's seed and
 * compares three hashes: the one stored by that run, the recomputed one, and the hash of the
 * active assignments in the database. match is true only when all three agree. Read-only.
 */
export async function verifyAllocation(db: NodePgDatabase) {
  const run = await latestCompletedRun(db);
  if (!run || run.result_hash === null) throw conflict("NO_COMPLETED_RUN", "there is no completed allocation run to verify");
  const input = await loadInput(db);
  const recomputedInputHash = inputHash(input, run.seed);
  const recomputedHash = resultHash(allocate(input, run.seed).assignments);
  const active = await activeHash(db);
  const match = recomputedHash === run.result_hash && active.hash === run.result_hash;
  logger.info({ runId: run.run_id, match }, "allocation verified");
  return {
    match,
    storedHash: run.result_hash,
    recomputedHash,
    activeHash: active.hash,
    runId: run.run_id,
    inputUnchanged: recomputedInputHash === run.input_hash,
  };
}

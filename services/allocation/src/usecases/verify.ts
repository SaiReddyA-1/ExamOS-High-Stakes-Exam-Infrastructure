import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { conflict, logger } from "@ph/platform";
import { allocateCompact, unplacedById } from "../domain/allocate.js";
import { inputHashCompact, resultHashCompact } from "../domain/hash.js";
import { trackHeapPeak } from "../heap.js";
import { activeHash, latestCompletedRun, loadCompactInput, loadUnplaced } from "../db/queries.js";

/**
 * Recomputes the allocation from the current input with the last completed run's seed. match is
 * true only when all of these hold: the recomputed result hash equals the stored one and the hash of
 * the active assignments, the input hash equals the one the run stored (nothing changed since), and
 * the recomputed unplaced list equals the unplaced table. Everything is read in one REPEATABLE READ
 * read-only transaction, so a run that commits meanwhile cannot give a half old, half new answer.
 * It proves "the stored state is what this code produces", not that the rule itself is right.
 */
export async function verifyAllocation(db: NodePgDatabase) {
  const heap = trackHeapPeak();
  const out = await db.transaction(
    async (tx) => {
      const run = await latestCompletedRun(tx);
      if (!run || run.result_hash === null) throw conflict("NO_COMPLETED_RUN", "there is no completed allocation run to verify");
      const input = await loadCompactInput(tx);
      const active = await activeHash(tx);
      const stored = await loadUnplaced(tx);
      return { run, input, active, stored };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const { run, input, active, stored } = out;
  const recomputed = allocateCompact(input, run.seed);
  const recomputedHash = resultHashCompact(recomputed);
  const inputUnchanged = inputHashCompact(input, run.seed) === run.input_hash;
  const recomputedUnplaced = unplacedById(recomputed);
  const unplacedMatch = recomputedUnplaced.length === stored.size && recomputedUnplaced.every((u) => stored.get(u.candidateId) === u.reason);
  const match = recomputedHash === run.result_hash && active.hash === run.result_hash && inputUnchanged && unplacedMatch;
  logger.info({ runId: run.run_id, match, inputUnchanged, unplacedMatch, heapPeakMb: heap.stop() }, "allocation verified");
  return {
    match,
    storedHash: run.result_hash,
    recomputedHash,
    activeHash: active.hash,
    runId: run.run_id,
    inputUnchanged,
    unplacedMatch,
  };
}

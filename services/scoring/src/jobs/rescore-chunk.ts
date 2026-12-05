import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, crashPoint, logger } from "@ph/platform";
import { one, rows } from "../db/client.js";
import { keyHead } from "../db/keys.js";
import { realTs } from "../db/locks.js";
import { scoreAgainst, type ResponseToScore } from "../db/scores.js";
import { completeRun } from "../usecases/rescore.js";

/** The lease: a short commit before the work, so the sweeper can tell "taken and not finished" from "never taken". */
async function takeLease(db: NodePgDatabase, runId: string, chunkNo: number): Promise<boolean> {
  const taken = await one<{ chunkNo: number }>(db, sql`
    update rescore_chunks set started_at = ${realTs(clock.realNow())}, attempts = attempts + 1
    where run_id = ${runId} and chunk_no = ${chunkNo} and status = 'pending'
    returning chunk_no as "chunkNo"`);
  return taken !== undefined;
}

/**
 * One chunk in one transaction (audit B2): compare-and-set the chunk pending to done first; only when that row
 * comes back are the scores inserted (on conflict do nothing), the run counter incremented and, for the last
 * chunk, rescore.completed emitted. A redelivered or swept duplicate finds the chunk done and changes nothing.
 */
export async function runRescoreChunk(db: NodePgDatabase, runId: string, chunkNo: number): Promise<void> {
  if (!(await takeLease(db, runId, chunkNo))) return;
  await db.transaction(async (tx) => {
    const chunk = await one<{ fromSheet: string; toSheet: string; shiftId: string; keyVersion: number }>(tx, sql`
      update rescore_chunks c set status = 'done', done_at = ${realTs(clock.realNow())}
      from rescore_runs r
      where c.run_id = ${runId} and c.chunk_no = ${chunkNo} and c.status = 'pending' and r.run_id = c.run_id
      returning c.from_sheet as "fromSheet", c.to_sheet as "toSheet", r.shift_id as "shiftId", r.key_version as "keyVersion"`);
    if (!chunk) return;
    const head = await keyHead(tx, chunk.shiftId, chunk.keyVersion);
    if (!head) throw new Error(`key ${chunk.shiftId} v${chunk.keyVersion} is missing`);
    const responses = await rows<ResponseToScore & Record<string, unknown>>(tx, sql`
      select sheet_id as "sheetId", shift_id as "shiftId", answers, read_version as "readVersion"
      from responses
      where shift_id = ${chunk.shiftId} and status = 'active'
        and sheet_id collate "C" between ${chunk.fromSheet} and ${chunk.toSheet}`);
    const written = await scoreAgainst(tx, head, responses, "missing");
    await crashPoint("scoring.mid_chunk");
    const run = await one<{ doneChunks: number; totalChunks: number }>(tx, sql`
      update rescore_runs set done_chunks = done_chunks + 1 where run_id = ${runId}
      returning done_chunks as "doneChunks", total_chunks as "totalChunks"`);
    logger.info({ runId, chunkNo, sheets: responses.length, written }, "rescore chunk done");
    if (run && run.doneChunks === run.totalChunks) await completeRun(tx, runId, chunk.shiftId, chunk.keyVersion);
  });
}

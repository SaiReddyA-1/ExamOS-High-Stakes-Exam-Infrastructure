import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { clock, emit, enqueue, logger } from "@ph/platform";
import { one, rows, type Db } from "../db/client.js";
import { realTs } from "../db/locks.js";

export const CHUNK_PRIORITY = 1;

/**
 * A rescore run for a new key version: active responses of the shift cut into chunks of `chunkSize` sheets by
 * sheet id (code unit order), one job per chunk, all in the caller's transaction. A shift with no responses
 * completes at once. Runs are unique per (shift, key version), so a second call changes nothing.
 */
export async function createRescoreRun(tx: Db, shiftId: string, keyVersion: number, chunkSize: number): Promise<string> {
  const runId = randomUUID();
  const inserted = await one<{ runId: string }>(tx, sql`
    insert into rescore_runs (run_id, shift_id, key_version, total_chunks, status)
    values (${runId}, ${shiftId}, ${keyVersion}, 0, 'running')
    on conflict (shift_id, key_version) do nothing
    returning run_id as "runId"`);
  if (!inserted) {
    const existing = await one<{ runId: string }>(tx, sql`
      select run_id as "runId" from rescore_runs where shift_id = ${shiftId} and key_version = ${keyVersion}`);
    return existing?.runId ?? runId;
  }
  const chunks = await rows<{ chunkNo: number }>(tx, sql`
    insert into rescore_chunks (run_id, chunk_no, from_sheet, to_sheet, sheet_count, enqueued_at)
    select ${runId}, chunk_no, min(sheet_id collate "C"), max(sheet_id collate "C"), count(*)::int, ${realTs(clock.realNow())}
    from (
      select sheet_id, ((row_number() over (order by sheet_id collate "C")) - 1) / ${chunkSize} as chunk_no
      from responses where shift_id = ${shiftId} and status = 'active'
    ) numbered
    group by chunk_no
    returning chunk_no as "chunkNo"`);
  await tx.execute(sql`update rescore_runs set total_chunks = ${chunks.length} where run_id = ${runId}`);
  if (chunks.length === 0) {
    await completeRun(tx, runId, shiftId, keyVersion);
  } else {
    for (const c of chunks) await enqueue(tx, "scoring.jobs", { kind: "rescore_chunk", runId, chunkNo: c.chunkNo }, { priority: CHUNK_PRIORITY });
  }
  logger.info({ runId, shiftId, keyVersion, chunks: chunks.length }, "rescore run created");
  return runId;
}

/** Marks the run completed and announces it with the number of sheets scored at that key version. */
export async function completeRun(tx: Db, runId: string, shiftId: string, keyVersion: number): Promise<void> {
  await tx.execute(sql`update rescore_runs set status = 'completed', completed_at = now() where run_id = ${runId}`);
  const counted = await one<{ n: number }>(tx, sql`
    select count(*)::int as n from scores s join responses r on r.sheet_id = s.sheet_id
    where s.shift_id = ${shiftId} and s.key_version = ${keyVersion} and r.status = 'active'`);
  await emit(tx, "rescore.completed", 1, runId, { runId, shiftId, keyVersion, sheets: counted?.n ?? 0 });
  logger.info({ runId, shiftId, keyVersion, sheets: counted?.n ?? 0 }, "rescore run completed");
}

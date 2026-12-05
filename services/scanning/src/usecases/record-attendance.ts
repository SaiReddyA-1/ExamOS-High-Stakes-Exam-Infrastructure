import { sql } from "drizzle-orm";
import type { scanningApi } from "@ph/contracts";
import { clock, emit } from "@ph/platform";
import type { ScanDeps } from "../deps.js";
import { emitRead } from "./ingest-sheet.js";

type Record_ = scanningApi.AttendanceRequest["records"][number];

/** One record per candidate: the latest recordedAt in the request wins (the table then keeps the latest overall). */
function latestPerCandidate(records: readonly Record_[]): Record_[] {
  const best = new Map<string, Record_>();
  for (const r of records) {
    const cur = best.get(r.candidateId);
    if (!cur || clock.parseIso(r.recordedAt) >= clock.parseIso(cur.recordedAt)) best.set(r.candidateId, r);
  }
  return [...best.values()].sort((a, b) => (a.candidateId < b.candidateId ? -1 : 1));
}

interface Changed extends Record<string, unknown> {
  candidate_id: string;
  status: "present" | "absent";
}

/**
 * Last writer wins on the device time, not on arrival order. Rows whose attendance really changed then
 * release (present) or flag (absent) the candidate's sheet if it is waiting, in the same transaction.
 */
export async function recordAttendance(deps: ScanDeps, centreId: string, records: readonly Record_[]): Promise<{ applied: number; ignored: number }> {
  const rows = latestPerCandidate(records);
  if (rows.length === 0) return { applied: 0, ignored: 0 };
  const ids = rows.map((r) => r.candidateId);
  return deps.db.transaction(async (tx) => {
    // Locks in sorted order, the same order every writer uses, so two requests cannot deadlock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('cand:' || t.id)) from (select value as id from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) order by 1) t`);
    const changed = await tx.execute<Changed>(sql`
      insert into attendance (candidate_id, shift_id, centre_id, status, recorded_at)
      select t.id, t.shift, ${centreId}, t.status, t.at::timestamptz
      from jsonb_to_recordset(${JSON.stringify(rows.map((r) => ({ id: r.candidateId, shift: r.shiftId, status: r.status, at: r.recordedAt })))}::jsonb)
        as t(id text, shift text, status text, at text)
      on conflict (candidate_id) do update
        set shift_id = excluded.shift_id, centre_id = excluded.centre_id, status = excluded.status, recorded_at = excluded.recorded_at
        where excluded.recorded_at > attendance.recorded_at
      returning candidate_id, status`);
    await releaseWaiting(tx, changed.rows.filter((c) => c.status === "present").map((c) => c.candidate_id));
    await flagWaiting(tx, changed.rows.filter((c) => c.status === "absent").map((c) => c.candidate_id));
    return { applied: changed.rows.length, ignored: rows.length - changed.rows.length };
  });
}

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];

interface Waiting extends Record<string, unknown> {
  sheet_id: string;
  candidate_id: string;
  shift_id: string;
  sha256: string;
  object_key: string;
  read_version: number;
  source: "machine" | "manual";
  answers: string;
}

async function releaseWaiting(tx: Tx, candidateIds: string[]): Promise<void> {
  if (candidateIds.length === 0) return;
  const released = await tx.execute<Waiting>(sql`
    with moved as (
      update sheets set status = 'released'
      where candidate_id = any(array(select jsonb_array_elements_text(${JSON.stringify(candidateIds)}::jsonb))) and status = 'awaiting_attendance'
      returning sheet_id, candidate_id, shift_id, sha256, object_key, read_version)
    select m.*, r.source, r.answers from moved m join readings r on r.sheet_id = m.sheet_id and r.read_version = m.read_version`);
  for (const s of released.rows) {
    await emitRead(tx, {
      sheetId: s.sheet_id, candidateId: s.candidate_id, shiftId: s.shift_id, answers: s.answers.trim(),
      source: s.source, objectKey: s.object_key, sha256: s.sha256, readVersion: s.read_version,
    });
  }
}

async function flagWaiting(tx: Tx, candidateIds: string[]): Promise<void> {
  if (candidateIds.length === 0) return;
  const flagged = await tx.execute<{ sheet_id: string; candidate_id: string }>(sql`
    update sheets set status = 'flagged_absent'
    where candidate_id = any(array(select jsonb_array_elements_text(${JSON.stringify(candidateIds)}::jsonb))) and status = 'awaiting_attendance'
    returning sheet_id, candidate_id`);
  for (const s of flagged.rows) {
    await emit(tx, "sheet.flagged", 1, s.sheet_id, { sheetId: s.sheet_id, candidateId: s.candidate_id, reason: "marked_absent" });
  }
}

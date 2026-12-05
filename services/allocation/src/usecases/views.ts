// Read-only views: centres, runs, occupancy, the export pages and the candidate's own seat.
// Every response is built from explicit field lists.
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { allocationApi, Page } from "@ph/contracts";
import { badRequest, notFound } from "@ph/platform";
import { emptyCapacities, type ShiftCapacities } from "../domain/centres.js";
import { decodeCursor, encodeCursor } from "../domain/cursor.js";
import { EXAM_SCHEDULE } from "../domain/schedule.js";
import type { SeatType, ShiftId } from "../domain/types.js";
import { RUN_COLUMNS, rows, type RunRow } from "../db/queries.js";

export function runView(r: RunRow): allocationApi.RunView & { dryRun: boolean; written: number; superseded: number; durationMs: number | null; error: string | null; createdAt: string; completedAt: string | null } {
  return {
    runId: r.run_id, kind: r.kind, status: r.status, seed: r.seed, inputHash: r.input_hash, resultHash: r.result_hash,
    assigned: r.assigned, unplaced: r.unplaced, dryRun: r.dry_run, written: r.written, superseded: r.superseded,
    durationMs: r.duration_ms, error: r.error, createdAt: r.created_at, completedAt: r.completed_at,
  };
}

export async function getRun(db: NodePgDatabase, runId: string) {
  const r = await rows<RunRow>(db, sql`select ${RUN_COLUMNS} from runs where run_id::text = ${runId}`);
  if (!r[0]) throw notFound("RUN_NOT_FOUND", "run not found");
  return runView(r[0]);
}

export async function listRuns(db: NodePgDatabase) {
  const r = await rows<RunRow>(db, sql`select ${RUN_COLUMNS} from runs order by seq desc limit 100`);
  return { items: r.map(runView) };
}

export async function listCentres(db: NodePgDatabase): Promise<{ centres: allocationApi.Centre[] }> {
  const c = await rows<{ centre_id: string; name: string; address: string; district: string }>(
    db,
    sql`select centre_id, name, address, district from centres order by centre_id collate "C"`,
  );
  const s = await rows<{ centre_id: string; shift_id: ShiftId; seat_type: SeatType; n: number }>(
    db,
    sql`select centre_id, shift_id, seat_type, count(*)::int as n from seats where status = 'open' group by 1, 2, 3`,
  );
  const caps = new Map<string, ShiftCapacities>();
  for (const r of s) {
    const c = caps.get(r.centre_id) ?? emptyCapacities();
    c[r.shift_id][r.seat_type] = r.n;
    caps.set(r.centre_id, c);
  }
  return {
    centres: c.map((r) => ({
      centreId: r.centre_id, name: r.name, address: r.address, district: r.district, shifts: caps.get(r.centre_id) ?? emptyCapacities(),
    })),
  };
}

export async function occupancy(db: NodePgDatabase) {
  const r = await rows<{ centre_id: string; shift_id: ShiftId; seat_type: SeatType; capacity: number; assigned: number }>(
    db,
    sql`select s.centre_id, s.shift_id, s.seat_type, count(*)::int as capacity, count(a.assignment_id)::int as assigned
        from seats s
        left join assignments a on a.centre_id = s.centre_id and a.shift_id = s.shift_id and a.seat_no = s.seat_no and a.status = 'active'
        where s.status = 'open'
        group by 1, 2, 3 order by s.centre_id collate "C", 2, 3`,
  );
  return { items: r.map((x) => ({ centreId: x.centre_id, shiftId: x.shift_id, seatType: x.seat_type, capacity: x.capacity, assigned: x.assigned })) };
}

function cursorKey(cursor: string | undefined): { candidateId: string; version: number } | null {
  if (cursor === undefined) return null;
  const parts = decodeCursor(cursor);
  const [candidateId, version] = parts ?? [];
  if (typeof candidateId !== "string" || typeof version !== "number") throw badRequest("BAD_CURSOR", "cursor is not valid");
  return { candidateId, version };
}

/** B6 export, keyset paged on (candidateId, version). Without runId: the whole current state. */
export async function exportAssignments(db: NodePgDatabase, q: z.infer<typeof allocationApi.AssignmentsQuerySchema>): Promise<Page<allocationApi.AssignmentExportItem>> {
  const after = cursorKey(q.cursor) ?? { candidateId: "", version: 0 };
  const byRun = q.runId === undefined ? sql`` : sql`and run_id::text = ${q.runId}`;
  const r = await rows<{ candidate_id: string; version: number; centre_id: string; shift_id: ShiftId; seat_no: number; seat_type: SeatType; status: "active" | "superseded"; run_id: string }>(
    db,
    sql`select candidate_id, version, centre_id, shift_id, seat_no, seat_type, status, run_id
        from assignments
        where status = ${q.status} ${byRun} and (candidate_id, version) > (${after.candidateId}, ${after.version})
        order by candidate_id, version limit ${q.limit + 1}`,
  );
  const page = r.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((x) => ({
      candidateId: x.candidate_id, version: x.version, centreId: x.centre_id, shiftId: x.shift_id, seatNo: x.seat_no, seatType: x.seat_type, status: x.status, runId: x.run_id,
    })),
    nextCursor: r.length > q.limit && last ? encodeCursor([last.candidate_id, last.version]) : null,
  };
}

export async function exportUnplaced(db: NodePgDatabase, q: { cursor?: string | undefined; limit: number }): Promise<Page<allocationApi.UnplacedExportItem>> {
  const after = cursorKey(q.cursor)?.candidateId ?? "";
  const r = await rows<{ candidate_id: string; reason: string; run_id: string }>(
    db,
    sql`select candidate_id, reason, run_id from unplaced where candidate_id > ${after} order by candidate_id limit ${q.limit + 1}`,
  );
  const page = r.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((x) => ({ candidateId: x.candidate_id, reason: x.reason, runId: x.run_id })),
    nextCursor: r.length > q.limit && last ? encodeCursor([last.candidate_id, 0]) : null,
  };
}

/** The caller's own active seat; 404 when there is none (never another candidate's). */
export async function mySeat(db: NodePgDatabase, candidateId: string) {
  const r = await rows<{ version: number; centre_id: string; name: string; address: string; district: string; shift_id: ShiftId; seat_no: number; seat_type: SeatType }>(
    db,
    sql`select a.version, c.centre_id, c.name, c.address, c.district, a.shift_id, a.seat_no, a.seat_type
        from assignments a join centres c on c.centre_id = a.centre_id
        where a.candidate_id = ${candidateId} and a.status = 'active'`,
  );
  const x = r[0];
  if (!x) throw notFound("SEAT_NOT_FOUND", "no seat assigned");
  const slot = EXAM_SCHEDULE[x.shift_id];
  return {
    candidateId, assignmentVersion: x.version,
    centre: { id: x.centre_id, name: x.name, address: x.address, district: x.district },
    shift: { id: x.shift_id, date: slot.date, reportingTime: slot.reportingTime },
    seatNo: x.seat_no, seatType: x.seat_type,
  };
}

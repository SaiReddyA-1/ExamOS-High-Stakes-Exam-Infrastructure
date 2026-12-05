// Shared reads and small helpers over the allocation database. Raw SQL through Drizzle's sql
// template with parameters; arrays go in as one parameter each (sql.param) for set-based writes.
import { sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ActiveSeat } from "../domain/diff.js";
import { InputBuilder, type CompactInput } from "../domain/compact.js";
import type { SeatType, ShiftId, UnplacedReason } from "../domain/types.js";

/** The database or a transaction. */
export type Exec = Pick<NodePgDatabase, "execute">;

/** Bulk statements carry at most this many rows (CONVENTIONS section 9). */
export const BATCH_ROWS = 5_000;

/** Serialises full runs, centre changes and synthetic loads against each other. */
export const ALLOCATION_LOCK_KEY = 727003;

export async function rows<T>(ex: Exec, query: SQL): Promise<T[]> {
  const result = await ex.execute(query);
  return result.rows as T[];
}

export function chunks<T>(items: readonly T[], size = BATCH_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The constraint name of a PostgreSQL error, also when Drizzle wraps it. */
export function constraintOf(err: unknown): string | undefined {
  for (let e: unknown = err, depth = 0; e !== null && typeof e === "object" && depth < 4; depth++) {
    const c = (e as { constraint?: unknown }).constraint;
    if (typeof c === "string") return c;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Applicants are read in key order batches of this size, so no query result holds them all. */
export const LOAD_BATCH = 10_000;

interface ApplicantRow {
  candidate_id: string;
  p1: string;
  p2: string;
  p3: string;
  need_ground: boolean;
  need_scribe: boolean;
  at: string;
}

/**
 * Everything the rule reads, in the compact form: all applicants (keyset batches over the primary
 * key, straight into typed arrays), active centres, and the open seat numbers of each centre, shift
 * and seat type as one array each (aggregated in PostgreSQL, so no row per seat reaches Node).
 */
export async function loadCompactInput(ex: Exec): Promise<CompactInput> {
  const b = new InputBuilder();
  let last = "";
  for (;;) {
    const a = await rows<ApplicantRow>(
      ex,
      sql`select candidate_id, district_prefs[1] as p1, district_prefs[2] as p2, district_prefs[3] as p3,
                 need_ground, need_scribe, (extract(epoch from applied_at) * 1000000)::bigint as at
          from applicants where candidate_id > ${last} order by candidate_id limit ${LOAD_BATCH}`,
    );
    for (const r of a) b.addApplicant(r.candidate_id, r.p1, r.p2, r.p3, r.need_ground, r.need_scribe, Number(r.at));
    if (a.length < LOAD_BATCH) break;
    last = (a[a.length - 1] as ApplicantRow).candidate_id;
  }
  const c = await rows<{ centre_id: string; district: string }>(ex, sql`select centre_id, district from centres where status = 'active'`);
  for (const r of c) b.addCentre(r.centre_id, r.district);
  const s = await rows<{ centre_id: string; shift_id: ShiftId; seat_type: SeatType; seat_nos: number[] }>(
    ex,
    sql`select s.centre_id, s.shift_id, s.seat_type, array_agg(s.seat_no order by s.seat_no) as seat_nos
        from seats s join centres c on c.centre_id = s.centre_id
        where s.status = 'open' and c.status = 'active'
        group by s.centre_id, s.shift_id, s.seat_type`,
  );
  for (const r of s) b.addSeats(r.centre_id, r.shift_id, r.seat_type, r.seat_nos);
  return b.build();
}

/** One batch of active seats after the given candidate id, in key order (keyset paging, no big result). */
export async function loadActiveSeatsAfter(ex: Exec, after: string, limit = LOAD_BATCH): Promise<ActiveSeat[]> {
  const r = await rows<{ candidate_id: string; centre_id: string; shift_id: ShiftId; seat_no: number }>(
    ex,
    sql`select candidate_id, centre_id, shift_id, seat_no from assignments
        where status = 'active' and candidate_id > ${after} order by candidate_id limit ${limit}`,
  );
  return r.map((x) => ({ candidateId: x.candidate_id, centreId: x.centre_id, shiftId: x.shift_id, seatNo: x.seat_no }));
}

export async function loadUnplaced(ex: Exec): Promise<Map<string, UnplacedReason>> {
  const r = await rows<{ candidate_id: string; reason: UnplacedReason }>(ex, sql`select candidate_id, reason from unplaced`);
  return new Map(r.map((x) => [x.candidate_id, x.reason]));
}

/**
 * Hash of the active assignments computed inside PostgreSQL by the contract rule (one line per
 * row, sorted by candidate id in byte order). Used by verify and by the INV3 self-check.
 */
export async function activeHash(ex: Exec): Promise<{ hash: string; count: number }> {
  const r = await rows<{ hash: string; count: number }>(
    ex,
    sql`select encode(sha256(convert_to(coalesce(string_agg(line, '' order by candidate_id collate "C"), ''), 'UTF8')), 'hex') as hash,
               count(*)::int as count
        from (select candidate_id, candidate_id || ',' || centre_id || ',' || shift_id || ',' || seat_no || chr(10) as line
              from assignments where status = 'active') t`,
  );
  return r[0] ?? { hash: "", count: 0 };
}

export interface RunRow {
  run_id: string;
  kind: "full" | "amendment";
  status: "queued" | "running" | "completed" | "failed";
  seed: number;
  dry_run: boolean;
  input_hash: string | null;
  result_hash: string | null;
  assigned: number;
  unplaced: number;
  written: number;
  superseded: number;
  attempts: number;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
}

/** Timestamps leave as ISO text (to_json), never as driver Date objects. */
export const RUN_COLUMNS = sql`run_id, kind, status, seed, dry_run, input_hash, result_hash, assigned, unplaced, written,
  superseded, attempts, duration_ms, error, to_json(created_at) #>> '{}' as created_at, to_json(completed_at) #>> '{}' as completed_at`;

export async function latestCompletedRun(ex: Exec): Promise<RunRow | undefined> {
  const r = await rows<RunRow>(ex, sql`select ${RUN_COLUMNS} from runs where status = 'completed' order by seq desc limit 1`);
  return r[0];
}

export async function activeRunId(ex: Exec): Promise<string | undefined> {
  const r = await rows<{ run_id: string }>(ex, sql`select run_id from runs where status in ('queued', 'running') limit 1`);
  return r[0]?.run_id;
}

export async function getSetting<T>(ex: Exec, name: string, fallback: T): Promise<T> {
  const r = await rows<{ value: T }>(ex, sql`select value from settings where name = ${name}`);
  return r[0] ? r[0].value : fallback;
}

export async function setSetting(ex: Exec, name: string, value: unknown): Promise<void> {
  await ex.execute(sql`insert into settings (name, value) values (${name}, ${JSON.stringify(value)}::jsonb)
                       on conflict (name) do update set value = excluded.value`);
}

import { sql } from "drizzle-orm";
import type { scanningApi } from "@ph/contracts";
import { conflict, emit } from "@ph/platform";
import type { ScanDeps } from "../deps.js";
import { sheetSetHash } from "../domain/manifest.js";

type Blocker = scanningApi.IntakeBlocker;

export interface IntakeView {
  shiftId: string;
  status: "open" | "closed";
  scoreable: number;
  sheetSetHash: string | null;
  openReviews: number;
  incompleteBatches: number;
  awaitingAttendance: number;
}

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];

export async function intakeView(deps: { db: Pick<ScanDeps["db"], "execute"> }, shiftId: string): Promise<IntakeView> {
  const found = await deps.db.execute<{
    status: "open" | "closed" | null; scoreable: number | null; hash: string | null;
    reviews: number; batches: number; awaiting: number;
  }>(sql`
    select
      (select status from intake where shift_id = ${shiftId}) as status,
      (select scoreable from intake where shift_id = ${shiftId}) as scoreable,
      (select sheet_set_hash from intake where shift_id = ${shiftId}) as hash,
      (select count(*)::int from review_items r join sheets s on s.sheet_id = r.sheet_id where r.status = 'open' and s.shift_id = ${shiftId}) as reviews,
      (select count(*)::int from batches where shift_id = ${shiftId} and status = 'open') as batches,
      (select count(*)::int from sheets where shift_id = ${shiftId} and status = 'awaiting_attendance') as awaiting`);
  const r = found.rows[0];
  const live = await deps.db.execute<{ n: number }>(sql`select count(*)::int as n from sheets where shift_id = ${shiftId} and status = 'released'`);
  return {
    shiftId,
    status: r?.status ?? "open",
    scoreable: r?.status === "closed" ? (r.scoreable ?? 0) : (live.rows[0]?.n ?? 0),
    sheetSetHash: r?.hash ?? null,
    openReviews: r?.reviews ?? 0,
    incompleteBatches: r?.batches ?? 0,
    awaitingAttendance: r?.awaiting ?? 0,
  };
}

async function blockersOf(tx: Tx, shiftId: string): Promise<Blocker[]> {
  const out: Blocker[] = [];
  const reviews = await tx.execute<{ id: string }>(sql`
    select r.sheet_id as id from review_items r join sheets s on s.sheet_id = r.sheet_id where r.status = 'open' and s.shift_id = ${shiftId}`);
  for (const r of reviews.rows) out.push({ kind: "open_review", ref: r.id });
  const batches = await tx.execute<{ id: string }>(sql`select batch_id as id from batches where shift_id = ${shiftId} and status = 'open'`);
  for (const b of batches.rows) out.push({ kind: "incomplete_batch", ref: b.id });
  // Sheets stored but not yet read cannot be counted either; the contract has no kind for them, so they share this one.
  const unread = await tx.execute<{ id: string }>(sql`select sheet_id as id from sheets where shift_id = ${shiftId} and status = 'stored'`);
  for (const u of unread.rows) out.push({ kind: "incomplete_batch", ref: `unread:${u.id}` });
  const waiting = await tx.execute<{ id: string }>(sql`select sheet_id as id from sheets where shift_id = ${shiftId} and status = 'awaiting_attendance'`);
  for (const w of waiting.rows) out.push({ kind: "awaiting_attendance", ref: w.id });
  return out;
}

/** Idempotent: a closed shift answers with its stored result and emits nothing a second time. */
export async function closeIntake(deps: ScanDeps, shiftId: string): Promise<IntakeView> {
  await deps.db.transaction(async (tx) => {
    await tx.execute(sql`insert into intake (shift_id) values (${shiftId}) on conflict (shift_id) do nothing`);
    const row = await tx.execute<{ status: string }>(sql`select status from intake where shift_id = ${shiftId} for update`);
    if (row.rows[0]?.status === "closed") return;
    const blockers = await blockersOf(tx, shiftId);
    if (blockers.length > 0) throw conflict("INTAKE_BLOCKED", "intake cannot close yet", blockers.slice(0, 200));
    const released = await tx.execute<{ id: string }>(sql`select sheet_id as id from sheets where shift_id = ${shiftId} and status = 'released'`);
    const hash = sheetSetHash(released.rows.map((r) => r.id));
    await tx.execute(sql`
      update intake set status = 'closed', scoreable = ${released.rows.length}, sheet_set_hash = ${hash}, closed_at = now() where shift_id = ${shiftId}`);
    await emit(tx, "intake.closed", 1, shiftId, { shiftId, scoreableSheets: released.rows.length, sheetSetHash: hash });
  });
  return intakeView(deps, shiftId);
}

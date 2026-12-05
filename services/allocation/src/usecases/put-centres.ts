import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { allocationApi } from "@ph/contracts";
import { badRequest, conflict, logger, type Tx } from "@ph/platform";
import { layoutSeats, planSeatAdditions, type SeatRow } from "../domain/centres.js";
import type { SeatType, ShiftId } from "../domain/types.js";
import { activeRunId, ALLOCATION_LOCK_KEY, chunks, latestCompletedRun, rows } from "../db/queries.js";

type CentreBody = allocationApi.Centre;
interface CentreSeat extends SeatRow {
  centreId: string;
}

async function insertSeats(tx: Tx, seatRows: readonly CentreSeat[]): Promise<void> {
  for (const b of chunks(seatRows)) {
    await tx.execute(sql`
      insert into seats (centre_id, shift_id, seat_no, seat_type)
      select * from unnest(${sql.param(b.map((s) => s.centreId))}::text[], ${sql.param(b.map((s) => s.shiftId))}::text[],
                           ${sql.param(b.map((s) => s.seatNo))}::int[], ${sql.param(b.map((s) => s.seatType))}::text[])`);
  }
}

async function upsertCentres(tx: Tx, centres: readonly CentreBody[]): Promise<void> {
  for (const b of chunks(centres)) {
    await tx.execute(sql`
      insert into centres (centre_id, name, address, district)
      select * from unnest(${sql.param(b.map((c) => c.centreId))}::text[], ${sql.param(b.map((c) => c.name))}::text[],
                           ${sql.param(b.map((c) => c.address))}::text[], ${sql.param(b.map((c) => c.district))}::text[])
      on conflict (centre_id) do update set name = excluded.name, address = excluded.address`);
  }
}

/** Before the first completed run the list is simply replaced. */
async function replaceAll(tx: Tx, centres: readonly CentreBody[]): Promise<number> {
  await tx.execute(sql`delete from seats`);
  await tx.execute(sql`delete from centres`);
  await upsertCentres(tx, centres);
  const seatRows = centres.flatMap((c) => layoutSeats(c.shifts).map((s) => ({ ...s, centreId: c.centreId })));
  await insertSeats(tx, seatRows);
  return seatRows.length;
}

async function existingState(tx: Tx): Promise<{ districts: Map<string, string>; seats: Map<string, SeatRow[]> }> {
  const c = await rows<{ centre_id: string; district: string }>(tx, sql`select centre_id, district from centres`);
  const s = await rows<{ centre_id: string; shift_id: ShiftId; seat_no: number; seat_type: SeatType }>(
    tx,
    sql`select centre_id, shift_id, seat_no, seat_type from seats where status = 'open'`,
  );
  const seats = new Map<string, SeatRow[]>();
  for (const r of s) seats.set(r.centre_id, [...(seats.get(r.centre_id) ?? []), { shiftId: r.shift_id, seatNo: r.seat_no, seatType: r.seat_type }]);
  return { districts: new Map(c.map((r) => [r.centre_id, r.district])), seats };
}

/**
 * After a completed run only additions are allowed (audit P1-C): new centres, more seats, a new
 * name or address. Fewer seats, a moved district or a missing centre would strand assigned
 * candidates; those go through cancellation (P2-C) and give 409 with every blocker listed.
 */
async function addOnly(tx: Tx, centres: readonly CentreBody[]): Promise<number> {
  const state = await existingState(tx);
  const blockers: unknown[] = [];
  const add: CentreSeat[] = [];
  const listed = new Set(centres.map((c) => c.centreId));
  for (const id of state.districts.keys()) if (!listed.has(id)) blockers.push({ centreId: id, problem: "centre missing from the list" });
  for (const c of centres) {
    const district = state.districts.get(c.centreId);
    if (district === undefined) {
      add.push(...layoutSeats(c.shifts).map((s) => ({ ...s, centreId: c.centreId })));
      continue;
    }
    if (district !== c.district) blockers.push({ centreId: c.centreId, problem: "district changed" });
    const plan = planSeatAdditions(state.seats.get(c.centreId) ?? [], c.shifts);
    if (plan.ok) add.push(...plan.add.map((s) => ({ ...s, centreId: c.centreId })));
    else blockers.push(...plan.reductions.map((r) => ({ centreId: c.centreId, problem: "fewer seats", ...r })));
  }
  if (blockers.length > 0) throw conflict("CAPACITY_REDUCTION_NOT_ALLOWED", "after a completed run centres and seats can only be added", blockers);
  await upsertCentres(tx, centres);
  await insertSeats(tx, add);
  return add.length;
}

export async function putCentres(db: NodePgDatabase, centres: readonly CentreBody[]): Promise<{ centres: number; seatsAdded: number }> {
  const ids = centres.map((c) => c.centreId);
  if (new Set(ids).size !== ids.length) throw badRequest("DUPLICATE_CENTRE", "a centreId appears twice in the list");
  const seatsAdded = await db.transaction(async (tx) => {
    const locked = await rows<{ ok: boolean }>(tx, sql`select pg_try_advisory_xact_lock(${ALLOCATION_LOCK_KEY}) as ok`);
    const active = await activeRunId(tx);
    if (!locked[0]?.ok || active !== undefined) {
      throw conflict("RUN_IN_PROGRESS", "centres cannot change while an allocation run is queued or running", [{ runId: active ?? null }]);
    }
    return (await latestCompletedRun(tx)) ? addOnly(tx, centres) : replaceAll(tx, centres);
  });
  logger.info({ centres: centres.length, seatsAdded }, "centres saved");
  return { centres: centres.length, seatsAdded };
}

// Seats are rows: capacity is the number of seat rows, so the database can refuse an overfill.
// This file turns the capacities of PUT /admin/centres into seat rows.
import type { SeatType, ShiftId } from "./types.js";
import { SHIFTS } from "./types.js";

export interface Capacity {
  general: number;
  ground: number;
  scribe: number;
}

export type ShiftCapacities = Record<ShiftId, Capacity>;

export interface SeatRow {
  shiftId: ShiftId;
  seatNo: number;
  seatType: SeatType;
}

/** Numbering inside a shift: scribe seats first, then ground floor, then general (accessible seats get the low numbers). */
const LAYOUT_ORDER: readonly SeatType[] = ["scribe", "ground", "general"];

/** The seat rows of a new centre (or of any centre before the first completed run). */
export function layoutSeats(shifts: ShiftCapacities): SeatRow[] {
  const rows: SeatRow[] = [];
  for (const shiftId of SHIFTS) {
    let seatNo = 0;
    for (const seatType of LAYOUT_ORDER) {
      for (let i = 0; i < shifts[shiftId][seatType]; i++) rows.push({ shiftId, seatNo: ++seatNo, seatType });
    }
  }
  return rows;
}

export interface Reduction {
  shiftId: ShiftId;
  seatType: SeatType;
  existing: number;
  requested: number;
}

export type SeatPlan = { ok: true; add: SeatRow[] } | { ok: false; reductions: Reduction[] };

/**
 * After a completed run seats may only be added (a reduction would strand assigned candidates;
 * it goes through cancellation instead). New seats get numbers after the highest existing number
 * of their shift, so no existing seat number changes.
 */
export function planSeatAdditions(existing: readonly SeatRow[], requested: ShiftCapacities): SeatPlan {
  const add: SeatRow[] = [];
  const reductions: Reduction[] = [];
  for (const shiftId of SHIFTS) {
    const inShift = existing.filter((s) => s.shiftId === shiftId);
    let seatNo = inShift.reduce((max, s) => Math.max(max, s.seatNo), 0);
    for (const seatType of LAYOUT_ORDER) {
      const have = inShift.filter((s) => s.seatType === seatType).length;
      const want = requested[shiftId][seatType];
      if (want < have) reductions.push({ shiftId, seatType, existing: have, requested: want });
      for (let i = have; i < want; i++) add.push({ shiftId, seatNo: ++seatNo, seatType });
    }
  }
  return reductions.length > 0 ? { ok: false, reductions } : { ok: true, add };
}

export function emptyCapacities(): ShiftCapacities {
  return { S1: { general: 0, ground: 0, scribe: 0 }, S2: { general: 0, ground: 0, scribe: 0 }, S3: { general: 0, ground: 0, scribe: 0 } };
}

/** Capacities as stored seats imply them. */
export function capacitiesOf(seats: readonly SeatRow[]): ShiftCapacities {
  const caps = emptyCapacities();
  for (const s of seats) caps[s.shiftId][s.seatType] += 1;
  return caps;
}

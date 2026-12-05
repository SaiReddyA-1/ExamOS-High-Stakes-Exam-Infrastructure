// A compact form of the allocation input, for the 900,000 run. Applicants are columns in typed
// arrays (district indexes, flags, application time as microseconds) plus one string per candidate id;
// seats are one sorted Int32Array per (centre, shift, seat type) instead of one object per seat.
// The rule and the hashes work on this form; the object form (AllocationInput) is converted into it.
import type { AllocationInput, SeatType, ShiftId } from "./types.js";
import { SEAT_TYPES, SHIFTS } from "./types.js";

export const FLAG_GROUND = 1;
export const FLAG_SCRIBE = 2;

/** One centre, shift and seat type with its open seat numbers in ascending order. */
export interface SeatPool {
  centreId: string;
  /** index into CompactInput.districts, or -1 when the centre is not in the input (such seats are never used) */
  district: number;
  shiftId: ShiftId;
  seatType: SeatType;
  seats: Int32Array;
}

export interface CompactInput {
  n: number;
  ids: string[];
  /** interned district names: every preference and every centre district */
  districts: string[];
  /** three district indexes per applicant */
  prefs: Uint16Array;
  flags: Uint8Array;
  /** application time in microseconds since the epoch (fixed-width UTC text order is the same order) */
  appliedAt: Float64Array;
  centres: { centreId: string; district: number }[];
  pools: SeatPool[];
}

/** "YYYY-MM-DDTHH:MM:SS.ffffffZ" to microseconds. */
export function appliedAtMicros(text: string): number {
  return Date.parse(`${text.slice(0, 23)}Z`) * 1000 + Number(text.slice(23, 26));
}

const MICROS_PER_DAY = 86_400_000_000;

/** Microseconds back to the fixed-width text the hash uses (calendar arithmetic, no clock or Date). */
export function appliedAtText(micros: number): string {
  const days = Math.floor(micros / MICROS_PER_DAY);
  let rest = micros - days * MICROS_PER_DAY;
  // Days since 1970-01-01 to a civil date (proleptic Gregorian, H. Hinnant's algorithm).
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const h = Math.floor(rest / 3_600_000_000);
  rest -= h * 3_600_000_000;
  const min = Math.floor(rest / 60_000_000);
  rest -= min * 60_000_000;
  const s = Math.floor(rest / 1_000_000);
  const us = rest - s * 1_000_000;
  const p = (n: number, w: number) => String(n).padStart(w, "0");
  return `${p(y, 4)}-${p(m, 2)}-${p(d, 2)}T${p(h, 2)}:${p(min, 2)}:${p(s, 2)}.${p(us, 6)}Z`;
}

function grow<T extends Uint8Array | Uint16Array | Float64Array>(a: T, size: number): T {
  const next = new (a.constructor as new (n: number) => T)(size);
  next.set(a);
  return next;
}

/** Collects the input row by row (the loader streams batches into it) and seals it into a CompactInput. */
export class InputBuilder {
  private districtIdx = new Map<string, number>();
  private districtNames: string[] = [];
  private ids: string[] = [];
  private prefs = new Uint16Array(3 * 1024);
  private flags = new Uint8Array(1024);
  private appliedAt = new Float64Array(1024);
  private centreList: { centreId: string; district: number }[] = [];
  private poolMap = new Map<string, { centreId: string; shiftId: ShiftId; seatType: SeatType; seats: number[] }>();

  district(name: string): number {
    let i = this.districtIdx.get(name);
    if (i === undefined) {
      i = this.districtNames.length;
      this.districtNames.push(name);
      this.districtIdx.set(name, i);
    }
    return i;
  }

  addApplicant(candidateId: string, p1: string, p2: string, p3: string, needGround: boolean, needScribe: boolean, appliedAtMicrosValue: number): void {
    const i = this.ids.length;
    if (i >= this.flags.length) {
      const size = this.flags.length * 2;
      this.prefs = grow(this.prefs, size * 3);
      this.flags = grow(this.flags, size);
      this.appliedAt = grow(this.appliedAt, size);
    }
    this.ids.push(candidateId);
    this.prefs[i * 3] = this.district(p1);
    this.prefs[i * 3 + 1] = this.district(p2);
    this.prefs[i * 3 + 2] = this.district(p3);
    this.flags[i] = (needGround ? FLAG_GROUND : 0) | (needScribe ? FLAG_SCRIBE : 0);
    this.appliedAt[i] = appliedAtMicrosValue;
  }

  addCentre(centreId: string, district: string): void {
    this.centreList.push({ centreId, district: this.district(district) });
  }

  /** Seat numbers of one (centre, shift, type); several calls for the same key are merged. */
  addSeats(centreId: string, shiftId: ShiftId, seatType: SeatType, seatNos: Iterable<number>): void {
    const key = `${centreId}\u0000${shiftId}\u0000${seatType}`;
    let pool = this.poolMap.get(key);
    if (!pool) {
      pool = { centreId, shiftId, seatType, seats: [] };
      this.poolMap.set(key, pool);
    }
    for (const s of seatNos) pool.seats.push(s);
  }

  build(): CompactInput {
    const n = this.ids.length;
    const districtOfCentre = new Map(this.centreList.map((c) => [c.centreId, c.district]));
    const pools: SeatPool[] = [];
    for (const p of this.poolMap.values()) {
      const seats = Int32Array.from(p.seats).sort();
      pools.push({ centreId: p.centreId, district: districtOfCentre.get(p.centreId) ?? -1, shiftId: p.shiftId, seatType: p.seatType, seats });
    }
    return {
      n,
      ids: this.ids,
      districts: this.districtNames,
      prefs: this.prefs.slice(0, n * 3),
      flags: this.flags.slice(0, n),
      appliedAt: this.appliedAt.slice(0, n),
      centres: this.centreList,
      pools,
    };
  }
}

/** The object form of the input as a compact one. */
export function toCompact(input: AllocationInput): CompactInput {
  const b = new InputBuilder();
  for (const a of input.applicants) b.addApplicant(a.candidateId, a.districtPrefs[0], a.districtPrefs[1], a.districtPrefs[2], a.needGround, a.needScribe, appliedAtMicros(a.appliedAt));
  for (const c of input.centres) b.addCentre(c.centreId, c.district);
  for (const s of input.seats) b.addSeats(s.centreId, s.shiftId, s.seatType, [s.seatNo]);
  return b.build();
}

export const shiftIndex = (s: ShiftId): number => SHIFTS.indexOf(s);
export const seatTypeIndex = (t: SeatType): number => SEAT_TYPES.indexOf(t);

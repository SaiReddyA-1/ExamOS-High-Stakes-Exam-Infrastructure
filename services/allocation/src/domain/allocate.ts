// The allocation rule (PLAN A.2 C7 and C13, A.3 Q1 and Q2), as one pure, deterministic function.
//
// 1. Accessibility first: scribe candidates (scribe seats only), then ground-floor candidates
//    (ground seats, then scribe seats left over), then everyone else (general seats first).
//    A final round (PLAN C13, decision D-18) gives the ground and then scribe seats still free to
//    general candidates who got no general seat, so nobody stays unplaced while a usable seat is free.
// 2. Inside each pass, rounds by preference: every candidate tries the first district, then those
//    still without a seat try the second, then the third, then every district in code order
//    ("outside preferences"). Inside a round: application time, then candidate id.
// 3. Inside a district: the preferred shift is hash(seed, candidateId) mod 3, then the next shifts;
//    per shift the seat types in pass order; per type the centres in id order; the lowest free seat
//    number of that type.
// Input order does not matter: everything is sorted here. Nothing reads the clock or Math.random.
import type { AllocationInput, AllocationResult, AssignmentOut, PrefRank, SeatType, ShiftId, UnplacedOut, UnplacedReason } from "./types.js";
import { SEAT_TYPES, SHIFTS } from "./types.js";
import { FLAG_GROUND, FLAG_SCRIBE, toCompact, type CompactInput, type SeatPool } from "./compact.js";

/** Code-unit order (never locale order), so every machine sorts the same way. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** FNV-1a 32 bit over the UTF-16 code units of the text. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Shifts in the order a candidate tries them: the preferred one from the seeded hash, then the next ones. */
export function shiftOrder(seed: number, candidateId: string): ShiftId[] {
  const first = fnv1a(`${seed}|${candidateId}`) % 3;
  return [0, 1, 2].map((k) => SHIFTS[(first + k) % 3] as ShiftId);
}

/** A pool with a pointer to the next free seat. */
interface PoolState {
  poolIdx: number;
  pool: SeatPool;
  next: number;
}

/** The pools of one district, shift and seat type, in centre id order, with a pointer past the full ones. */
interface Lane {
  pools: PoolState[];
  ptr: number;
}

const REASONS: readonly UnplacedReason[] = ["no_scribe_seat", "no_ground_seat", "no_general_seat"];
const R_SCRIBE = 1;
const R_GROUND = 2;
const R_GENERAL = 3;
const T_GENERAL = SEAT_TYPES.indexOf("general");
const T_GROUND = SEAT_TYPES.indexOf("ground");
const T_SCRIBE = SEAT_TYPES.indexOf("scribe");

/** The allocation in index form: parallel arrays over the applicants, no object per candidate. */
export interface CompactResult {
  input: CompactInput;
  /** index into input.pools of the seat's pool, or -1 when unplaced */
  poolOf: Int32Array;
  seatNo: Int32Array;
  rank: Uint8Array;
  /** 0 when placed, else 1 scribe, 2 ground, 3 general */
  reason: Uint8Array;
  /** applicant indexes sorted by candidate id (code-unit order) */
  idOrder: Uint32Array;
  assigned: number;
  unplaced: number;
}

export function sortedByCandidateId(ids: readonly string[]): Uint32Array {
  const order = new Uint32Array(ids.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  return order.sort((a, b) => compareText(ids[a] as string, ids[b] as string));
}

interface Ctx {
  input: CompactInput;
  lanes: (Lane | undefined)[];
  centreDistricts: number[];
  firstShift: Uint8Array;
  out: CompactResult;
}

const laneIndex = (district: number, shift: number, type: number): number => (district * 3 + shift) * 3 + type;

function buildLanes(input: CompactInput): { lanes: (Lane | undefined)[]; centreDistricts: number[] } {
  const lanes: (Lane | undefined)[] = new Array(input.districts.length * 9).fill(undefined);
  input.pools.forEach((pool, poolIdx) => {
    if (pool.district < 0) return;
    const li = laneIndex(pool.district, SHIFTS.indexOf(pool.shiftId), SEAT_TYPES.indexOf(pool.seatType));
    const lane = lanes[li] ?? { pools: [], ptr: 0 };
    lane.pools.push({ poolIdx, pool, next: 0 });
    lanes[li] = lane;
  });
  for (const lane of lanes) lane?.pools.sort((a, b) => compareText(a.pool.centreId, b.pool.centreId));
  const centreDistricts = [...new Set(input.centres.map((c) => c.district))].sort((a, b) => compareText(input.districts[a] as string, input.districts[b] as string));
  return { lanes, centreDistricts };
}

function takeFromLane(lane: Lane | undefined): { poolIdx: number; seatNo: number } | null {
  if (!lane) return null;
  while (lane.ptr < lane.pools.length) {
    const ps = lane.pools[lane.ptr] as PoolState;
    if (ps.next < ps.pool.seats.length) {
      const seatNo = ps.pool.seats[ps.next] as number;
      ps.next += 1;
      return { poolIdx: ps.poolIdx, seatNo };
    }
    lane.ptr += 1;
  }
  return null;
}

function tryDistrict(ctx: Ctx, i: number, district: number, types: readonly number[], rank: PrefRank): boolean {
  const first = ctx.firstShift[i] as number;
  for (let k = 0; k < 3; k++) {
    const shift = (first + k) % 3;
    for (const type of types) {
      const seat = takeFromLane(ctx.lanes[laneIndex(district, shift, type)]);
      if (seat) {
        ctx.out.poolOf[i] = seat.poolIdx;
        ctx.out.seatNo[i] = seat.seatNo;
        ctx.out.rank[i] = rank;
        ctx.out.reason[i] = 0;
        return true;
      }
    }
  }
  return false;
}

interface PassSpec {
  types: readonly number[];
  reason: number;
}

/** Preference rounds 1 to 3, then every district in code order; whoever finds no seat gets the pass reason. */
function runPass(ctx: Ctx, group: readonly number[], spec: PassSpec): void {
  let remaining = group;
  for (const round of [1, 2, 3] as const) {
    const left: number[] = [];
    for (const i of remaining) {
      if (!tryDistrict(ctx, i, ctx.input.prefs[i * 3 + round - 1] as number, spec.types, round)) left.push(i);
    }
    remaining = left;
  }
  for (const i of remaining) {
    let got = false;
    for (const district of ctx.centreDistricts) {
      got = tryDistrict(ctx, i, district, spec.types, 4);
      if (got) break;
    }
    if (!got) ctx.out.reason[i] = spec.reason;
  }
}

const PASSES: { pick: (flags: number) => boolean; spec: PassSpec }[] = [
  { pick: (f) => (f & FLAG_SCRIBE) !== 0, spec: { types: [T_SCRIBE], reason: R_SCRIBE } },
  { pick: (f) => (f & FLAG_SCRIBE) === 0 && (f & FLAG_GROUND) !== 0, spec: { types: [T_GROUND, T_SCRIBE], reason: R_GROUND } },
  { pick: (f) => f === 0, spec: { types: [T_GENERAL], reason: R_GENERAL } },
];

/** PLAN C13 (decision D-30): leftover ground, then scribe seats go to general candidates still without a seat. */
const FINAL_SPEC: PassSpec = { types: [T_GROUND, T_SCRIBE], reason: R_GENERAL };

/** Deterministic allocation on the compact form: same input and seed give the same result. */
export function allocateCompact(input: CompactInput, seed: number): CompactResult {
  const n = input.n;
  const { lanes, centreDistricts } = buildLanes(input);
  const firstShift = new Uint8Array(n);
  for (let i = 0; i < n; i++) firstShift[i] = fnv1a(`${seed}|${input.ids[i]}`) % 3;
  const out: CompactResult = {
    input,
    poolOf: new Int32Array(n).fill(-1),
    seatNo: new Int32Array(n),
    rank: new Uint8Array(n),
    reason: new Uint8Array(n),
    idOrder: sortedByCandidateId(input.ids),
    assigned: 0,
    unplaced: 0,
  };
  const ctx: Ctx = { input, lanes, centreDistricts, firstShift, out };
  // Fairness order: application time, then candidate id (the id order is already sorted, so a stable
  // sort by time over it gives exactly that).
  const fair = Uint32Array.from(out.idOrder).sort((a, b) => (input.appliedAt[a] as number) - (input.appliedAt[b] as number));
  for (const pass of PASSES) {
    const group: number[] = [];
    for (const i of fair) if (pass.pick(input.flags[i] as number)) group.push(i);
    runPass(ctx, group, pass.spec);
  }
  // Final round: only after every accessibility need is met (all passes are done), same order rules.
  const leftover: number[] = [];
  for (const i of fair) if (out.reason[i] === R_GENERAL) leftover.push(i);
  if (leftover.length > 0) runPass(ctx, leftover, FINAL_SPEC);
  for (let i = 0; i < n; i++) {
    if ((out.poolOf[i] as number) >= 0) out.assigned += 1;
    else out.unplaced += 1;
  }
  return out;
}

export function assignmentAt(r: CompactResult, i: number): AssignmentOut {
  const pool = r.input.pools[r.poolOf[i] as number] as SeatPool;
  return {
    candidateId: r.input.ids[i] as string,
    centreId: pool.centreId,
    shiftId: pool.shiftId,
    seatNo: r.seatNo[i] as number,
    seatType: pool.seatType,
    prefRank: r.rank[i] as PrefRank,
  };
}

/** Assigned candidates in candidate id order. */
export function* assignmentsById(r: CompactResult): Generator<AssignmentOut> {
  for (const i of r.idOrder) if ((r.poolOf[i] as number) >= 0) yield assignmentAt(r, i);
}

/** Unplaced candidates in candidate id order. */
export function unplacedById(r: CompactResult): UnplacedOut[] {
  const out: UnplacedOut[] = [];
  for (const i of r.idOrder) {
    if ((r.poolOf[i] as number) < 0) out.push({ candidateId: r.input.ids[i] as string, reason: REASONS[(r.reason[i] as number) - 1] as UnplacedReason });
  }
  return out;
}

/** Deterministic allocation: same input and seed give the same result, whatever the input order. */
export function allocate(input: AllocationInput, seed: number): AllocationResult {
  const r = allocateCompact(toCompact(input), seed);
  return { assignments: [...assignmentsById(r)], unplaced: unplacedById(r) };
}

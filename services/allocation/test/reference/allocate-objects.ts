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
import type {
  AllocationInput,
  AllocationResult,
  ApplicantIn,
  AssignmentOut,
  PrefRank,
  SeatType,
  ShiftId,
  UnplacedOut,
  UnplacedReason,
} from "../../src/domain/types.js";
import { SHIFTS } from "../../src/domain/types.js";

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

interface Pool {
  centreId: string;
  seats: number[];
  next: number;
}

/** The centres of one district, shift and seat type, in id order, with a pointer past the full ones. */
interface Lane {
  pools: Pool[];
  ptr: number;
}

type Lanes = Map<string, Lane>;

const laneKey = (district: string, shiftId: ShiftId, seatType: SeatType): string => `${district}\u0000${shiftId}\u0000${seatType}`;

function buildLanes(input: AllocationInput): { lanes: Lanes; districts: string[] } {
  const districtOf = new Map(input.centres.map((c) => [c.centreId, c.district]));
  const pools = new Map<string, Pool>();
  for (const s of input.seats) {
    const district = districtOf.get(s.centreId);
    if (district === undefined) continue;
    const key = laneKey(district, s.shiftId, s.seatType) + `\u0000${s.centreId}`;
    let pool = pools.get(key);
    if (!pool) {
      pool = { centreId: s.centreId, seats: [], next: 0 };
      pools.set(key, pool);
    }
    pool.seats.push(s.seatNo);
  }
  const lanes: Lanes = new Map();
  for (const [key, pool] of pools) {
    pool.seats.sort((a, b) => a - b);
    const lk = key.slice(0, key.lastIndexOf("\u0000"));
    const lane = lanes.get(lk) ?? { pools: [], ptr: 0 };
    lane.pools.push(pool);
    lanes.set(lk, lane);
  }
  for (const lane of lanes.values()) lane.pools.sort((a, b) => compareText(a.centreId, b.centreId));
  const districts = [...new Set(input.centres.map((c) => c.district))].sort(compareText);
  return { lanes, districts };
}

function takeFromLane(lane: Lane | undefined): { centreId: string; seatNo: number } | null {
  if (!lane) return null;
  while (lane.ptr < lane.pools.length) {
    const pool = lane.pools[lane.ptr] as Pool;
    if (pool.next < pool.seats.length) {
      const seatNo = pool.seats[pool.next] as number;
      pool.next += 1;
      return { centreId: pool.centreId, seatNo };
    }
    lane.ptr += 1;
  }
  return null;
}

interface PassSpec {
  types: readonly SeatType[];
  reason: UnplacedReason;
}

function tryDistrict(lanes: Lanes, seed: number, a: ApplicantIn, district: string, types: readonly SeatType[], rank: PrefRank): AssignmentOut | null {
  for (const shiftId of shiftOrder(seed, a.candidateId)) {
    for (const seatType of types) {
      const seat = takeFromLane(lanes.get(laneKey(district, shiftId, seatType)));
      if (seat) return { candidateId: a.candidateId, centreId: seat.centreId, shiftId, seatNo: seat.seatNo, seatType, prefRank: rank };
    }
  }
  return null;
}

function runPass(
  lanes: Lanes,
  districts: readonly string[],
  seed: number,
  group: readonly ApplicantIn[],
  spec: PassSpec,
  out: { assignments: AssignmentOut[]; unplaced: UnplacedOut[] },
): void {
  let remaining = group;
  for (const round of [1, 2, 3] as const) {
    const left: ApplicantIn[] = [];
    for (const a of remaining) {
      const got = tryDistrict(lanes, seed, a, a.districtPrefs[round - 1] as string, spec.types, round);
      if (got) out.assignments.push(got);
      else left.push(a);
    }
    remaining = left;
  }
  for (const a of remaining) {
    let got: AssignmentOut | null = null;
    for (const district of districts) {
      got = tryDistrict(lanes, seed, a, district, spec.types, 4);
      if (got) break;
    }
    if (got) out.assignments.push(got);
    else out.unplaced.push({ candidateId: a.candidateId, reason: spec.reason });
  }
}

function byFairness(a: ApplicantIn, b: ApplicantIn): number {
  return compareText(a.appliedAt, b.appliedAt) || compareText(a.candidateId, b.candidateId);
}

const PASSES: { pick: (a: ApplicantIn) => boolean; spec: PassSpec }[] = [
  { pick: (a) => a.needScribe, spec: { types: ["scribe"], reason: "no_scribe_seat" } },
  { pick: (a) => !a.needScribe && a.needGround, spec: { types: ["ground", "scribe"], reason: "no_ground_seat" } },
  { pick: (a) => !a.needScribe && !a.needGround, spec: { types: ["general"], reason: "no_general_seat" } },
];

const FINAL_SPEC: PassSpec = { types: ["ground", "scribe"], reason: "no_general_seat" };

/** Deterministic allocation: same input and seed give the same result, whatever the input order. */
export function allocate(input: AllocationInput, seed: number): AllocationResult {
  const { lanes, districts } = buildLanes(input);
  const sorted = [...input.applicants].sort(byFairness);
  const out = { assignments: [] as AssignmentOut[], unplaced: [] as UnplacedOut[] };
  for (const pass of PASSES) runPass(lanes, districts, seed, sorted.filter(pass.pick), pass.spec, out);
  // Final round: only after every accessibility need is met (all passes are done), same order rules.
  const leftoverIds = new Set(out.unplaced.filter((u) => u.reason === "no_general_seat").map((u) => u.candidateId));
  if (leftoverIds.size > 0) {
    out.unplaced = out.unplaced.filter((u) => !leftoverIds.has(u.candidateId));
    runPass(lanes, districts, seed, sorted.filter((a) => leftoverIds.has(a.candidateId)), FINAL_SPEC, out);
  }
  out.assignments.sort((a, b) => compareText(a.candidateId, b.candidateId));
  out.unplaced.sort((a, b) => compareText(a.candidateId, b.candidateId));
  return out;
}

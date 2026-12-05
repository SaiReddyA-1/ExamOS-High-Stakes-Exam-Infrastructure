// fast-check property over the pure function (TASKS.md P1-C: 1,000 runs). On failure fast-check
// prints the seed and the shrunk counterexample.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mulberry32, shuffle } from "@ph/testkit";
import { allocate } from "../src/domain/allocate.js";
import { resultHash } from "../src/domain/hash.js";
import type { AllocationInput, ApplicantIn, SeatIn, SeatType, ShiftId } from "../src/domain/types.js";

const DISTRICTS = ["D1", "D2", "D3", "D4", "D9"];
const SHIFTS: ShiftId[] = ["S1", "S2", "S3"];
const TYPES: SeatType[] = ["scribe", "ground", "general"];

const capacity = fc.record({ scribe: fc.nat(2), ground: fc.nat(2), general: fc.nat(4) });
const centre = fc.record({ district: fc.constantFrom("D1", "D2", "D3", "D4"), shifts: fc.tuple(capacity, capacity, capacity) });
const person = fc.record({
  prefs: fc.tuple(fc.constantFrom(...DISTRICTS), fc.constantFrom(...DISTRICTS), fc.constantFrom(...DISTRICTS)),
  need: fc.constantFrom("none", "none", "none", "ground", "scribe"),
  minute: fc.nat(5),
});

const world = fc.record({
  centres: fc.array(centre, { maxLength: 5 }),
  people: fc.array(person, { maxLength: 45 }),
  seed: fc.integer(),
  shuffleSeed: fc.integer(),
});

type World = typeof world extends fc.Arbitrary<infer T> ? T : never;

function build(w: World): AllocationInput {
  const centres = w.centres.map((c, i) => ({ centreId: `CEN${String(i).padStart(2, "0")}`, district: c.district }));
  const seats: SeatIn[] = [];
  w.centres.forEach((c, i) => {
    SHIFTS.forEach((shiftId, s) => {
      let seatNo = 0;
      for (const seatType of TYPES) for (let k = 0; k < (c.shifts[s] as Record<SeatType, number>)[seatType]; k++) seats.push({ centreId: `CEN${String(i).padStart(2, "0")}`, shiftId, seatNo: ++seatNo, seatType });
    });
  });
  const applicants: ApplicantIn[] = w.people.map((p, i) => ({
    candidateId: `C${String(i + 1).padStart(7, "0")}`,
    districtPrefs: p.prefs,
    needGround: p.need === "ground",
    needScribe: p.need === "scribe",
    appliedAt: `2026-10-01T09:0${p.minute}:00.000000Z`,
  }));
  return { centres, seats, applicants };
}

function checkInvariants(input: AllocationInput, seed: number): void {
  const r = allocate(input, seed);
  const seatType = new Map(input.seats.map((s) => [`${s.centreId}|${s.shiftId}|${s.seatNo}`, s.seatType]));
  const used = new Set<string>();
  for (const a of r.assignments) {
    const key = `${a.centreId}|${a.shiftId}|${a.seatNo}`;
    expect(seatType.get(key), "seat exists with that type").toBe(a.seatType);
    expect(used.has(key), "seat used once").toBe(false);
    used.add(key);
  }
  const ids = [...r.assignments.map((a) => a.candidateId), ...r.unplaced.map((u) => u.candidateId)];
  expect(ids.sort()).toEqual(input.applicants.map((a) => a.candidateId).sort());
  const byId = new Map(input.applicants.map((a) => [a.candidateId, a]));
  for (const a of r.assignments) {
    const p = byId.get(a.candidateId) as ApplicantIn;
    if (p.needScribe) expect(a.seatType).toBe("scribe");
    else if (p.needGround) expect(["ground", "scribe"]).toContain(a.seatType);
    else expect(a.seatType).toBe("general");
  }
  // Nobody is left out while a seat they could use is still free.
  const free = (types: SeatType[]) => input.seats.some((s) => types.includes(s.seatType) && !used.has(`${s.centreId}|${s.shiftId}|${s.seatNo}`));
  for (const u of r.unplaced) {
    const p = byId.get(u.candidateId) as ApplicantIn;
    expect(free(p.needScribe ? ["scribe"] : p.needGround ? ["ground", "scribe"] : ["general"])).toBe(false);
  }
}

describe("allocate: properties", () => {
  it("never overfills, places everyone once or lists them, meets needs, leaves no usable seat idle", () => {
    fc.assert(fc.property(world, (w) => checkInvariants(build(w), w.seed)), { numRuns: 1000 });
  });

  it("is deterministic and does not depend on input order", () => {
    fc.assert(
      fc.property(world, (w) => {
        const input = build(w);
        const rng = mulberry32(w.shuffleSeed);
        const permuted: AllocationInput = {
          applicants: shuffle(rng, input.applicants),
          centres: shuffle(rng, input.centres),
          seats: shuffle(rng, input.seats),
        };
        const a = allocate(input, w.seed);
        expect(allocate(input, w.seed)).toEqual(a);
        expect(resultHash(allocate(permuted, w.seed).assignments)).toBe(resultHash(a.assignments));
        expect(allocate(permuted, w.seed)).toEqual(a);
      }),
      { numRuns: 1000 },
    );
  });
});

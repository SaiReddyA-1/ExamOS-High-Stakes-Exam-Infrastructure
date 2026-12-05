import { describe, expect, it } from "vitest";
import { assignmentHash } from "@ph/testkit";
import { capacitiesOf, layoutSeats, planSeatAdditions, type ShiftCapacities } from "../src/domain/centres.js";
import { decodeCursor, encodeCursor } from "../src/domain/cursor.js";
import { diffResult } from "../src/domain/diff.js";
import { inputHash, resultHash } from "../src/domain/hash.js";
import { syntheticCapacity } from "../src/domain/synthetic.js";
import type { AllocationInput, AssignmentOut } from "../src/domain/types.js";

const cap = (general: number, ground: number, scribe: number) => ({ general, ground, scribe });
const shifts = (c: ReturnType<typeof cap>): ShiftCapacities => ({ S1: c, S2: c, S3: c });

describe("hashes", () => {
  const rows = [
    { candidateId: "C0000002", centreId: "CB", shiftId: "S2", seatNo: 4 },
    { candidateId: "C0000001", centreId: "CA", shiftId: "S1", seatNo: 10 },
  ];

  it("resultHash follows the contract rule and equals the independent testkit implementation", () => {
    expect(resultHash(rows)).toBe(assignmentHash(rows));
    expect(resultHash(rows)).toBe(resultHash([...rows].reverse()));
    expect(resultHash([])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  const input: AllocationInput = {
    applicants: [
      { candidateId: "C0000001", districtPrefs: ["D1", "D2", "D3"], needGround: false, needScribe: false, appliedAt: "2026-10-01T09:00:00.000000Z" },
      { candidateId: "C0000002", districtPrefs: ["D2", "D1", "D3"], needGround: true, needScribe: false, appliedAt: "2026-10-01T09:01:00.000000Z" },
    ],
    centres: [{ centreId: "CA", district: "D1" }],
    seats: [{ centreId: "CA", shiftId: "S1", seatNo: 1, seatType: "general" }, { centreId: "CA", shiftId: "S1", seatNo: 2, seatType: "ground" }],
  };

  it("inputHash ignores order and changes with any field or the seed", () => {
    const base = inputHash(input, 1);
    const reordered = { applicants: [...input.applicants].reverse(), centres: input.centres, seats: [...input.seats].reverse() };
    expect(inputHash(reordered, 1)).toBe(base);
    expect(inputHash(input, 2)).not.toBe(base);
    const changed = { ...input, applicants: [{ ...input.applicants[0]!, needScribe: true }, input.applicants[1]!] };
    expect(inputHash(changed, 1)).not.toBe(base);
    const moreSeats = { ...input, seats: [...input.seats, { centreId: "CA", shiftId: "S2" as const, seatNo: 1, seatType: "general" as const }] };
    expect(inputHash(moreSeats, 1)).not.toBe(base);
  });
});

describe("diffResult", () => {
  const out = (id: string, seatNo: number): AssignmentOut => ({ candidateId: id, centreId: "CA", shiftId: "S1", seatNo, seatType: "general", prefRank: 1 });
  const cur = (id: string, seatNo: number) => ({ candidateId: id, centreId: "CA", shiftId: "S1" as const, seatNo });

  it.each([
    { name: "identical rerun writes nothing", current: [cur("C1", 1), cur("C2", 2)], next: [out("C1", 1), out("C2", 2)], kept: 2, supersede: [], insert: [] },
    { name: "first run inserts all", current: [], next: [out("C1", 1)], kept: 0, supersede: [], insert: ["C1"] },
    { name: "moved seat supersedes and inserts", current: [cur("C1", 1)], next: [out("C1", 3)], kept: 0, supersede: ["C1"], insert: ["C1"] },
    { name: "now unplaced only supersedes", current: [cur("C1", 1), cur("C2", 2)], next: [out("C2", 2)], kept: 1, supersede: ["C1"], insert: [] },
  ])("$name", ({ current, next, kept, supersede, insert }) => {
    const d = diffResult(current, next);
    expect(d.kept).toBe(kept);
    expect(d.supersede).toEqual(supersede);
    expect(d.insert.map((a) => a.candidateId)).toEqual(insert);
  });
});

describe("centre seats", () => {
  it("lays out scribe, then ground, then general seats per shift from 1", () => {
    const rows = layoutSeats(shifts(cap(2, 1, 1)));
    expect(rows.filter((r) => r.shiftId === "S1")).toEqual([
      { shiftId: "S1", seatNo: 1, seatType: "scribe" },
      { shiftId: "S1", seatNo: 2, seatType: "ground" },
      { shiftId: "S1", seatNo: 3, seatType: "general" },
      { shiftId: "S1", seatNo: 4, seatType: "general" },
    ]);
    expect(capacitiesOf(rows)).toEqual(shifts(cap(2, 1, 1)));
  });

  it.each([
    { name: "no change", want: cap(2, 1, 1), add: 0 },
    { name: "two more general seats", want: cap(4, 1, 1), add: 6 },
    { name: "one more scribe seat", want: cap(2, 1, 2), add: 3 },
  ])("additions: $name", ({ want, add }) => {
    const plan = planSeatAdditions(layoutSeats(shifts(cap(2, 1, 1))), shifts(want));
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.add).toHaveLength(add);
      // new numbers come after the existing ones, so no assigned seat number changes
      for (const s of plan.add) expect(s.seatNo).toBeGreaterThan(4);
    }
  });

  it("refuses a reduction and names it", () => {
    const plan = planSeatAdditions(layoutSeats(shifts(cap(2, 1, 1))), { ...shifts(cap(2, 1, 1)), S2: cap(1, 1, 1) });
    expect(plan).toEqual({ ok: false, reductions: [{ shiftId: "S2", seatType: "general", existing: 2, requested: 1 }] });
  });
});

describe("cursor and synthetic sizes", () => {
  it("round-trips a cursor and rejects junk", () => {
    expect(decodeCursor(encodeCursor(["C0000009", 2]))).toEqual(["C0000009", 2]);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from("{}").toString("base64url"))).toBeNull();
  });

  it.each([
    { applicants: 900_000, centres: 1_500 },
    { applicants: 20_000, centres: 40 },
    { applicants: 10, centres: 1 },
  ])("synthetic capacity covers $applicants applicants with headroom", ({ applicants, centres }) => {
    const c = syntheticCapacity(applicants, centres);
    expect(c.scribe + c.ground + c.general).toBe(c.perShift);
    expect(c.perShift * centres * 3).toBeGreaterThanOrEqual(applicants);
    expect(c.scribe * centres * 3).toBeGreaterThanOrEqual(Math.ceil(applicants * 0.01));
  });
});

describe("application time in microseconds", () => {
  it("round trips the fixed-width text, including leap days and the century rules", async () => {
    const { appliedAtMicros, appliedAtText } = await import("../src/domain/compact.js");
    for (const text of ["2026-10-01T09:00:00.000000Z", "2024-02-29T23:59:59.999999Z", "2000-03-01T00:00:00.000001Z", "1999-12-31T12:34:56.123456Z", "2100-03-01T00:00:00.000000Z"]) {
      expect(appliedAtText(appliedAtMicros(text))).toBe(text);
    }
  });
});

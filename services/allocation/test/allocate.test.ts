import { describe, expect, it } from "vitest";
import { allocate, fnv1a, shiftOrder } from "../src/domain/allocate.js";
import type { AllocationInput, ApplicantIn, SeatIn, SeatType, ShiftId } from "../src/domain/types.js";

const at = (hhmm: string): string => `2026-10-01T${hhmm}:00.000000Z`;

function applicant(id: string, prefs: [string, string, string], appliedAt: string, needs: "none" | "ground" | "scribe" = "none"): ApplicantIn {
  return { candidateId: id, districtPrefs: prefs, needGround: needs === "ground", needScribe: needs === "scribe", appliedAt };
}

function seats(centreId: string, shiftId: ShiftId, types: SeatType[]): SeatIn[] {
  return types.map((seatType, i) => ({ centreId, shiftId, seatNo: i + 1, seatType }));
}

const seatOf = (r: ReturnType<typeof allocate>, id: string) => r.assignments.find((a) => a.candidateId === id);

describe("allocate: hand-checked tiny worlds", () => {
  const centres = [{ centreId: "CA", district: "D1" }, { centreId: "CB", district: "D2" }];
  const world: AllocationInput = {
    centres,
    seats: [...seats("CA", "S1", ["general", "general", "ground", "scribe"]), ...seats("CB", "S1", ["general"])],
    applicants: [
      applicant("C0000001", ["D1", "D2", "D3"], at("10:00")),
      applicant("C0000002", ["D1", "D2", "D3"], at("09:00")),
      applicant("C0000003", ["D1", "D2", "D3"], at("11:00")),
      applicant("C0000004", ["D2", "D1", "D3"], at("12:00"), "ground"),
      applicant("C0000005", ["D2", "D1", "D3"], at("13:00"), "scribe"),
    ],
  };

  it("places accessibility first, then by preference round and application time", () => {
    const r = allocate(world, 7);
    expect(r.unplaced).toEqual([]);
    expect(r.assignments).toEqual([
      { candidateId: "C0000001", centreId: "CA", shiftId: "S1", seatNo: 2, seatType: "general", prefRank: 1 },
      { candidateId: "C0000002", centreId: "CA", shiftId: "S1", seatNo: 1, seatType: "general", prefRank: 1 },
      { candidateId: "C0000003", centreId: "CB", shiftId: "S1", seatNo: 1, seatType: "general", prefRank: 2 },
      { candidateId: "C0000004", centreId: "CA", shiftId: "S1", seatNo: 3, seatType: "ground", prefRank: 2 },
      { candidateId: "C0000005", centreId: "CA", shiftId: "S1", seatNo: 4, seatType: "scribe", prefRank: 2 },
    ]);
  });

  it("tight capacity gives unplaced rows and never a seat twice", () => {
    const tight = { ...world, applicants: [...world.applicants, applicant("C0000006", ["D3", "D2", "D1"], at("14:00"))] };
    const r = allocate(tight, 7);
    expect(r.unplaced).toEqual([{ candidateId: "C0000006", reason: "no_general_seat" }]);
    expect(r.assignments).toHaveLength(5);
    const keys = r.assignments.map((a) => `${a.centreId}|${a.shiftId}|${a.seatNo}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("rounds by preference: a later first preference beats an earlier second preference", () => {
    const w: AllocationInput = {
      centres,
      seats: seats("CB", "S1", ["general"]),
      applicants: [applicant("C0000010", ["D1", "D2", "D3"], at("08:00")), applicant("C0000011", ["D2", "D1", "D3"], at("09:00"))],
    };
    const r = allocate(w, 1);
    expect(seatOf(r, "C0000011")).toMatchObject({ centreId: "CB", prefRank: 1 });
    expect(r.unplaced).toEqual([{ candidateId: "C0000010", reason: "no_general_seat" }]);
  });

  it("outside preferences takes the lowest district code with space", () => {
    const w: AllocationInput = {
      centres: [{ centreId: "CZ", district: "D2" }, { centreId: "CY", district: "D1" }],
      seats: [...seats("CZ", "S1", ["general"]), ...seats("CY", "S1", ["general"])],
      applicants: [applicant("C0000020", ["D7", "D8", "D9"], at("08:00"))],
    };
    expect(seatOf(allocate(w, 1), "C0000020")).toMatchObject({ centreId: "CY", prefRank: 4 });
  });

  it("a ground-floor need may use a scribe seat; a general candidate never takes an accessible seat", () => {
    const w: AllocationInput = {
      centres,
      seats: seats("CA", "S1", ["scribe", "ground"]),
      applicants: [applicant("C0000030", ["D1", "D2", "D3"], at("08:00"), "ground"), applicant("C0000031", ["D1", "D2", "D3"], at("07:00"), "ground"), applicant("C0000032", ["D1", "D2", "D3"], at("06:00"))],
    };
    const r = allocate(w, 1);
    expect(seatOf(r, "C0000031")).toMatchObject({ seatType: "ground", seatNo: 2 });
    expect(seatOf(r, "C0000030")).toMatchObject({ seatType: "scribe", seatNo: 1 });
    expect(r.unplaced).toEqual([{ candidateId: "C0000032", reason: "no_general_seat" }]);
  });

  it("a scribe need is unplaced rather than given a ground or general seat", () => {
    const w: AllocationInput = { centres, seats: seats("CA", "S1", ["ground", "general"]), applicants: [applicant("C0000040", ["D1", "D2", "D3"], at("08:00"), "scribe")] };
    expect(allocate(w, 1).unplaced).toEqual([{ candidateId: "C0000040", reason: "no_scribe_seat" }]);
  });

  it("ties on application time are broken by candidate id", () => {
    const w: AllocationInput = {
      centres,
      seats: seats("CA", "S1", ["general"]),
      applicants: [applicant("C0000051", ["D1", "D2", "D3"], at("08:00")), applicant("C0000050", ["D1", "D2", "D3"], at("08:00"))],
    };
    const r = allocate(w, 1);
    expect(seatOf(r, "C0000050")).toBeDefined();
    expect(r.unplaced.map((u) => u.candidateId)).toEqual(["C0000051"]);
  });
});

describe("allocate: shift preference", () => {
  it("shiftOrder starts at hash(seed, id) mod 3 and visits each shift once", () => {
    const order = shiftOrder(42, "C0000001");
    expect(order[0]).toBe(["S1", "S2", "S3"][fnv1a("42|C0000001") % 3]);
    expect(new Set(order).size).toBe(3);
  });

  it("the preferred shift is used first, the next shift when it is full", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `C${String(i + 1).padStart(7, "0")}`);
    const first = ids[0] as string;
    const pref = shiftOrder(9, first)[0] as ShiftId;
    const second = ids.find((id) => id !== first && shiftOrder(9, id)[0] === pref) as string;
    const w: AllocationInput = {
      centres: [{ centreId: "CA", district: "D1" }],
      seats: [...seats("CA", "S1", ["general"]), ...seats("CA", "S2", ["general"]), ...seats("CA", "S3", ["general"])],
      applicants: [applicant(first, ["D1", "D2", "D3"], at("08:00")), applicant(second, ["D1", "D2", "D3"], at("09:00"))],
    };
    const r = allocate(w, 9);
    expect(seatOf(r, first)?.shiftId).toBe(pref);
    expect(seatOf(r, second)?.shiftId).toBe(shiftOrder(9, second)[1]);
  });

  it("a different seed can change the shift spread", () => {
    const ids = Array.from({ length: 300 }, (_, i) => `C${String(i + 1).padStart(7, "0")}`);
    const a = ids.map((id) => shiftOrder(1, id)[0]).join("");
    const b = ids.map((id) => shiftOrder(2, id)[0]).join("");
    expect(a).not.toBe(b);
    for (const s of ["S1", "S2", "S3"]) expect(ids.filter((id) => shiftOrder(1, id)[0] === s).length).toBeGreaterThan(70);
  });
});

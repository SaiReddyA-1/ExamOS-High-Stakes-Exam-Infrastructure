// Every outside check gets one test that breaks the data on purpose and expects a violation.
import { assignmentHash } from "@ph/testkit";
import { describe, expect, it } from "vitest";
import type { AssignmentItem, UnplacedItem } from "../src/contract-shapes.js";
import { evaluateCapacity, evaluateSeatNumbers } from "../src/invariants/inv02.js";
import { evaluateCoverage, evaluateHashes } from "../src/invariants/inv03.js";
import { buildProbes, extraVerifyFields, judgeProbe, secretsOf } from "../src/invariants/inv10.js";
import { probeCandidate } from "../src/world.js";
import type { World } from "../src/world.js";

const row = (candidateId: string, seatNo: number, over: Partial<AssignmentItem> = {}): AssignmentItem => ({
  candidateId, version: 1, centreId: "c1", shiftId: "S1", seatNo, seatType: "general", status: "active", runId: "r1", ...over,
});
const capacities: World["capacities"] = { c1: { S1: { general: 2, ground: 1, scribe: 0 } } };

describe("INV2 capacity and seat numbers", () => {
  const good = [row("C0000001", 1), row("C0000002", 2), row("C0000003", 3, { seatType: "ground" })];

  it("clean data has no violations", () => {
    expect(evaluateCapacity(good, capacities)).toMatchObject({ source: "runner-oracle", checked: 3, violations: 0 });
    expect(evaluateSeatNumbers(good)).toMatchObject({ source: "public-api", checked: 3, violations: 0 });
  });

  it("one seat over capacity is a violation", () => {
    const e = evaluateCapacity([...good, row("C0000004", 4)], capacities);
    expect(e.violations).toBe(1);
    expect(e.sample[0]).toMatchObject({ centreId: "c1", shiftId: "S1", seatType: "general", assigned: 3, capacity: 2 });
  });

  it("a seat type with no capacity, or an unseeded centre, is a violation", () => {
    expect(evaluateCapacity([row("C0000005", 9, { seatType: "scribe" })], capacities).violations).toBe(1);
    expect(evaluateCapacity([row("C0000006", 1, { centreId: "elsewhere" })], capacities).violations).toBe(1);
  });

  it("a seat number used twice is a violation", () => {
    expect(evaluateSeatNumbers([...good, row("C0000009", 2)]).violations).toBe(1);
  });
});

describe("INV3 coverage and result hash", () => {
  const ids = ["C0000001", "C0000002", "C0000003"];
  const active = [row("C0000001", 1), row("C0000002", 2)];
  const unplaced: UnplacedItem[] = [{ candidateId: "C0000003", reason: "no seat", runId: "r1" }];

  it("seat or unplaced for everyone is clean", () => {
    expect(evaluateCoverage(ids, active, unplaced)).toMatchObject({ checked: 3, violations: 0 });
  });

  it("two seats, both, neither, or a stranger are violations", () => {
    expect(evaluateCoverage(ids, [...active, row("C0000001", 5)], unplaced).violations).toBe(1);
    expect(evaluateCoverage(ids, [...active, row("C0000003", 6)], unplaced).violations).toBe(1);
    expect(evaluateCoverage(ids, active, []).violations).toBe(1);
    expect(evaluateCoverage(ids, [...active, row("C9999999", 7)], unplaced).violations).toBe(1);
  });

  it("hash checks: stored vs export, across runs, and the current state", () => {
    const h = assignmentHash(active);
    const runs = [
      { runId: "r1", kind: "full" as const, storedHash: h, exportHash: h },
      { runId: "r2", kind: "full" as const, storedHash: h, exportHash: h },
    ];
    expect(evaluateHashes(runs, h)).toMatchObject({ checked: 2, violations: 0 });
    expect(evaluateHashes([runs[0]!, { ...runs[1]!, storedHash: "x", exportHash: "x" }], "x").violations).toBe(1);
    expect(evaluateHashes([{ ...runs[0]!, storedHash: "lie" }], h).violations).toBe(2);
    expect(evaluateHashes(runs, assignmentHash([active[0]!])).violations).toBe(1);
  });
});

describe("INV10 probes", () => {
  const a = probeCandidate("C0000001", { dob: "1990-01-01" });
  const b = probeCandidate("C0000002", { dob: "1991-02-02", name: "Harini Rao", phone: "9000000002", orderIds: ["o-b"], sheetIds: ["s-b"] });
  const probes = buildProbes(a, b);
  const headers = new Headers();

  it("builds probes for B's objects, staff routes, A's own pages and the public lookup", () => {
    expect(probes.map((p) => p.kind)).toEqual(expect.arrayContaining(["foreign-object", "staff-route", "own-page", "public-lookup"]));
    expect(probes.find((p) => p.path === "/orders/o-b")?.kind).toBe("foreign-object");
  });

  it("another candidate's order answered with 200 or 403 is a violation; 404 is right", () => {
    const p = probes.find((x) => x.path === "/orders/o-b")!;
    expect(judgeProbe(p, { status: 404, body: {}, headers }, secretsOf(b))).toBeNull();
    expect(judgeProbe(p, { status: 200, body: { orderId: "o-b" }, headers }, secretsOf(b))).toContain("answered 200");
    expect(judgeProbe(p, { status: 403, body: {}, headers }, secretsOf(b))).toContain("answered 403");
  });

  it("A's own page mentioning B is a violation", () => {
    const p = probes.find((x) => x.path === "/me/application")!;
    expect(judgeProbe(p, { status: 200, body: { candidateId: "C0000001" }, headers }, secretsOf(b))).toBeNull();
    expect(judgeProbe(p, { status: 200, body: { note: "see Harini Rao" }, headers }, secretsOf(b))).toContain("another candidate's data");
  });

  it("a staff route open to a candidate is a violation", () => {
    const p = probes.find((x) => x.path === "/admin/allocation/assignments")!;
    expect(judgeProbe(p, { status: 403, body: {}, headers }, [])).toBeNull();
    expect(judgeProbe(p, { status: 200, body: { items: [] }, headers }, [])).toContain("answered 200");
  });

  it("QR verify with a field outside the allow-list is caught", () => {
    expect(extraVerifyFields({ valid: true, status: "valid", maskedName: "H**** R**" })).toEqual([]);
    expect(extraVerifyFields({ valid: true, phone: "9000000002", dob: "1991-02-02" })).toEqual(["phone", "dob"]);
  });
});

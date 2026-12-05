// Fixes for the second review of the runner (G1 to G12): a check must not pass when it checked nothing,
// or when the work it checks never happened. Each test failed before its fix.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { UnreachableError } from "../src/clients/http.js";
import { busyQueues, quiesce } from "../src/quiesce.js";
import type { QueueDepth } from "../src/quiesce.js";
import { resetAll } from "../src/reset.js";
import type { Evidence } from "../src/contract-shapes.js";
import { defOf } from "../src/invariants/catalog.js";
import { evaluateReleasedPerCandidate, evaluateScores } from "../src/invariants/inv04.js";
import type { ScoreRow, SheetRow } from "../src/invariants/inv04.js";
import { decide } from "../src/invariants/types.js";
import type { SnapshotEntry } from "@ph/contracts";
import { evaluateFinalRevision, evaluateNormalised, evaluateRanks } from "../src/invariants/inv05.js";
import type { KeyRecord } from "../src/world.js";
import { evaluatePayers } from "../src/invariants/inv01.js";
import { evaluateHashes } from "../src/invariants/inv03.js";
import { evaluateSnapshotHashes } from "../src/invariants/inv07.js";
import type { GatewayLedgerEntry, HubLedgerEntry } from "../src/invariants/ledgers.js";
import { sendsPerSheet } from "../src/scenarios/s07.js";
import { isoPlusMs } from "../src/scenarios/lib/util.js";
import { evaluatePlacement } from "../src/scenarios/s02.js";
import type { AssignmentItem } from "../src/contract-shapes.js";
import { evaluatePdfSizes } from "../src/invariants/inv08.js";
import type { CardRow } from "../src/invariants/inv08.js";
import { isMissingRoute } from "../src/invariants/inv10.js";
import { judge } from "../src/scenario.js";
import { countsText, countStatuses, formatInvariantDetail } from "../src/scoreboard.js";
import type { InvariantResult } from "../src/contract-shapes.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ev = (source: Evidence["source"], checked: number, expectedRows?: number, violations = 0): Evidence =>
  ({ source, check: "c", checked, violations, sample: [], ...(expectedRows !== undefined ? { expectedRows } : {}) });

const sheet = (i: number, status = "released"): SheetRow =>
  ({ sheetId: `sh${i}`, sha256: sha(`s${i}`), candidateId: `C000000${i}`, shiftId: "S1", status, batchId: "b1", sheetRef: `s${i}`, readVersion: 1 }) as SheetRow;
const score = (i: number, keyVersion = 1): ScoreRow =>
  ({ sheetId: `sh${i}`, candidateId: `C000000${i}`, shiftId: "S1", keyVersion, raw: "10.00", correct: 10, wrong: 0, blank: 140, dropped: 0 }) as ScoreRow;
const must = [1, 2, 3].map((i) => ({ candidateId: `C000000${i}`, shiftId: "S1" as const }));

describe("G1: nothing released or scored is a FAIL", () => {
  it("expected rows with checked 0 fails the invariant", () => {
    const r = decide(defOf("INV4"), { evidence: [ev("public-api", 5), ev("simulator-ledger", 5), ev("public-api", 0, 3)], blockers: [] });
    expect(r.status).toBe("FAIL");
    expect(r.failReason).toContain("checked 0");
    expect(judge([], [r], null).reasons[0]).toContain("INV4 FAIL: checked 0");
  });
  it("sheets stuck before release, no scores: S7 population is missing, violation", () => {
    const stuck = [1, 2, 3].map((i) => sheet(i, "awaiting_attendance"));
    const e = evaluateScores(stuck, [], { S1: 1 }, must, ["S1"]);
    expect(e.violations).toBeGreaterThan(0);
    expect(e.expectedRows).toBe(3);
    expect(evaluateReleasedPerCandidate(stuck, 3).checked).toBe(0);
    expect(decide(defOf("INV4"), { evidence: [ev("public-api", 5), ev("simulator-ledger", 5), evaluateReleasedPerCandidate(stuck, 3)], blockers: [] }).status).toBe("FAIL");
  });
  it("released but unscored candidates are a violation, scored ones are checked", () => {
    const sheets = [1, 2, 3].map((i) => sheet(i));
    expect(evaluateScores(sheets, [score(1), score(2)], { S1: 1 }, must, ["S1"]).violations).toBeGreaterThan(0);
    expect(evaluateScores(sheets, [score(1), score(2), score(3)], { S1: 1 }, must, ["S1"])).toMatchObject({ checked: 3, violations: 0, expectedRows: 3 });
  });
  it("a missing key at scoring, when the runner published one, is a violation", () => {
    const sheets = [1, 2, 3].map((i) => sheet(i));
    expect(evaluateScores(sheets, [], {}, must, ["S1"]).violations).toBeGreaterThan(0);
  });
});

describe("G5: blocked is its own status and fails the scenario", () => {
  const blocked = decide(defOf("INV2"), { evidence: [ev("public-api", 9), ev("runner-oracle", 9)], blockers: ["allocation export answered 500"] });
  it("a crashed or blocked check is BLOCKED, not NA", () => {
    expect(blocked).toMatchObject({ status: "BLOCKED", blockedReason: "allocation export answered 500" });
  });
  it("a scenario with a blocked invariant fails even when it is not in mustHold", () => {
    const j = judge(["INV8"], [{ ...blocked, id: "INV3" }, { id: "INV8", name: "x", status: "PASS", evidence: [] }], null);
    expect(j.result).toBe("FAIL");
    expect(j.reasons.join()).toContain("INV3 blocked: allocation export answered 500");
  });
  it("not written yet stays NA", () => {
    expect(decide(defOf("INV6"), { evidence: [], blockers: [], pending: "not written" }).status).toBe("NA");
  });
  it("blocked is counted separately and printed", () => {
    const rs: InvariantResult[] = [blocked, { id: "INV1", name: "n", status: "NA", evidence: [], naReason: "not exercised" }];
    expect(countsText(countStatuses(rs))).toBe("0 hold, 0 fail, 1 n/a, 1 blocked");
    expect(formatInvariantDetail(blocked)).toContain("blocked");
  });
  it("notes survive on PASS and show in the detail", () => {
    const r = decide(defOf("INV2"), { evidence: [ev("public-api", 9), ev("runner-oracle", 9)], blockers: [], notes: ["probes used a runner-signed token"] });
    expect(r.status).toBe("PASS");
    expect(formatInvariantDetail(r)).toContain("note: probes used a runner-signed token");
  });
  it("INV10: a ROUTE_NOT_FOUND 404 is not a correct refusal", () => {
    expect(isMissingRoute({ status: 404, body: { error: { code: "ROUTE_NOT_FOUND" } } } as never)).toBe(true);
    expect(isMissingRoute({ status: 404, body: { error: { code: "NOT_FOUND" } } } as never)).toBe(false);
  });
});

describe("G6: quiesce and reset", () => {
  const depth = (name: string, ready: number, consumers?: number): QueueDepth => ({ name, ready, unacked: 0, ...(consumers !== undefined ? { consumers } : {}) });
  const quiet = { timeoutMs: 120, stableMs: 0, intervalMs: 10, log: () => undefined };
  const svc = (q: QueueDepth[]) => ({ queues: async () => ({ queues: q.map((x) => ({ name: x.name, exists: true, ready: x.ready, unacked: 0, consumers: x.consumers ?? 1 })) }) }) as never;

  it("a queue with work and no consumer is busy unless named expected idle", () => {
    expect(busyQueues([depth("scanning.ingest", 5, 0)]).map((q) => q.name)).toEqual(["scanning.ingest"]);
    expect(busyQueues([depth("scanning.ingest", 5, 0)], ["scanning.ingest"])).toEqual([]);
  });
  it("dead workers make quiesce fail with that message", async () => {
    const services = { scanning: svc([depth("scanning.ingest", 5, 0)]) } as never;
    await expect(quiesce({ services, mgmt: null, ...quiet })).rejects.toThrow(/scanning\.ingest.*no consumer/);
  });
  it("a failing management API is a quiesce error, not a stopped component", async () => {
    const services = { scanning: svc([]) } as never;
    const mgmt = { read: async () => { throw new UnreachableError("rabbitmq-management", "status 401"); }, purge: async () => undefined };
    await expect(quiesce({ services, mgmt, ...quiet })).rejects.toThrow(/management API failed/);
  });
  it("reset purges the wait tier queues", async () => {
    const purged: string[] = [];
    const mgmt = { read: async () => [], purge: async (names: readonly string[]) => { purged.push(...names); } };
    const out = await resetAll({} as never, {} as never, 1, mgmt);
    expect(out.failed).toEqual([]);
    expect(purged.length).toBeGreaterThan(0);
    expect(purged.every((n) => n.startsWith("ph.wait"))).toBe(true);
  });
});

describe("G4: card PDFs from an earlier run do not count", () => {
  const card = (i: number): CardRow => ({ cardId: `c${i}`, candidateId: `C000000${i}`, version: 1, status: "valid", qrToken: `t${i}`, objectKey: `cards/${i}.pdf`, assignmentVersion: 1, photoVersion: 1 }) as unknown as CardRow;
  it("an empty or missing PDF is a violation", () => {
    expect(evaluatePdfSizes([card(1), card(2), card(3)], [900, 0, null])).toMatchObject({ checked: 3, violations: 2 });
    expect(evaluatePdfSizes([card(1)], [900]).violations).toBe(0);
  });
  it("reset empties the id keyed buckets", async () => {
    const cleared: string[] = [];
    const out = await resetAll({} as never, {} as never, 1, null, { clearBucket: async (b) => { cleared.push(b); return 1; } });
    expect(out.failed).toEqual([]);
    expect(cleared.sort()).toEqual(["admit-cards", "photos", "snapshots"]);
  });
  it("a bucket that cannot be cleared fails the reset", async () => {
    const out = await resetAll({} as never, {} as never, 1, null, { clearBucket: async () => { throw new Error("denied"); } });
    expect(out.failed.length).toBe(3);
  });
});

describe("G3: a final revision must be normalised, ranked and on the latest final key", () => {
  const key = (keyVersion: number, final: boolean): KeyRecord => ({ shiftId: "S1", keyVersion, items: [], marking: { correct: 1, wrong: 0 } as never, final });
  const e = (id: string, over: Partial<SnapshotEntry> = {}): SnapshotEntry => ({
    candidateId: id, shiftId: "S1", sheetId: `sh-${id}`, imageSha256: "x", keyVersion: 2, normalisationVersion: 1, raw: "10.00", normalised: "50.00",
    correct: 10, wrong: 0, blank: 0, dropped: 0, rank: 1, selectedPost: null, departmentId: null, changed: false, explanation: null, ...over,
  }) as SnapshotEntry;
  const keys = [key(1, false), key(2, true)];
  it("a clean final revision passes", () => {
    expect(evaluateFinalRevision(2, [e("C1"), e("C2", { rank: 2 })], keys).violations).toBe(0);
  });
  it("entries with null normalised, version and rank (the normalise step never ran) fail", () => {
    const hollow = [e("C1", { normalised: null, normalisationVersion: null, rank: null })];
    expect(evaluateFinalRevision(2, hollow, keys).violations).toBe(1);
    const n = evaluateNormalised(2, hollow, new Map(), true);
    expect(n).toMatchObject({ checked: 0, expectedRows: 1 });
    expect(decide(defOf("INV5"), { evidence: [ev("runner-oracle", 5), ev("object-store", 5), n], blockers: [] }).status).toBe("FAIL");
    expect(evaluateRanks(2, hollow, {}, true)).toMatchObject({ checked: 0, expectedRows: 1 });
  });
  it("an entry built on the provisional key fails although it is self consistent", () => {
    expect(evaluateFinalRevision(2, [e("C1", { keyVersion: 1 })], keys).violations).toBe(1);
  });
});

describe("G8 and C4: nobody unplaced while a usable seat is free", () => {
  const person = (i: number, needs = { groundFloor: false, scribe: false }) => ({ candidateId: `C${i}`, applicant: { dob: "2000-01-01", needs, feeCategory: "waived" as const } }) as never;
  const seat = (i: number, seatType: "general" | "ground" | "scribe"): AssignmentItem => ({ candidateId: `C${i}`, version: 1, centreId: "c1", shiftId: "S1", seatNo: i, seatType, status: "active", runId: "r" });
  const caps = { c1: { S1: { general: 2, ground: 1, scribe: 1 } } };
  const un = (i: number) => ({ candidateId: `C${i}`, reason: "no seat", runId: "r" });

  it("an engine that stops early (one unplaced beside empty accessible seats) fails", () => {
    const people = [person(1), person(2), person(3), person(4)];
    const r = evaluatePlacement(people, [seat(1, "general"), seat(2, "general"), seat(3, "ground")], [un(4)], caps);
    expect(r.problems.join()).toContain("unplaced while a seat they may use is free");
  });
  it("leftover accessible seats given to general candidates is clean", () => {
    const people = [person(1), person(2), person(3), person(4), person(5)];
    const r = evaluatePlacement(people, [seat(1, "general"), seat(2, "general"), seat(3, "ground"), seat(4, "scribe")], [un(5)], caps);
    expect(r.problems).toEqual([]);
  });
  it("a candidate with neither a seat nor an unplaced row fails", () => {
    expect(evaluatePlacement([person(1), person(2)], [seat(1, "general")], [], caps).problems.join()).toContain("neither a seat nor an unplaced row");
  });
  it("an unplaced candidate with a scribe need fails", () => {
    const r = evaluatePlacement([person(1, { groundFloor: false, scribe: true })], [], [un(1)], { c1: { S1: { general: 0, ground: 0, scribe: 0 } } });
    expect(r.problems.join()).toContain("accessibility need are unplaced");
  });
});

describe("G7, G9 to G12", () => {
  const at = "2026-12-06T00:00:00.000Z";
  const chargeE = (orderRef: string, attemptRef: string): GatewayLedgerEntry =>
    ({ seq: 1, kind: "charge", attemptRef, orderRef, gatewayTxnId: `t-${attemptRef}`, refundOf: null, amountPaise: 50000, status: "succeeded", refundRef: null, at });

  it("G9: one applicant charged on two orders, or a charge on an unknown order, is a violation", () => {
    const payers = [{ candidateId: "C1", orderId: "o1", expectPaid: true, declinedFirst: false }];
    expect(evaluatePayers(payers, [chargeE("o1", "a1")]).violations).toBe(0);
    expect(evaluatePayers(payers, [chargeE("o1", "a1"), chargeE("o2", "a2")]).violations).toBe(1);
    const two = [...payers, { candidateId: "C1", orderId: "o2", expectPaid: true, declinedFirst: false }];
    expect(evaluatePayers(two, [chargeE("o1", "a1"), chargeE("o2", "a2")]).violations).toBe(1);
  });

  it("G11: runs in one input epoch are compared even when the service reports different input hashes", () => {
    const run = (runId: string, exportHash: string, inputHash: string) => ({ runId, kind: "full" as const, storedHash: exportHash, exportHash, inputHash, inputEpoch: 1 });
    const r = evaluateHashes([run("r1", "h1", "in-a"), run("r2", "h1", "in-b")], "h1");
    expect(r.violations).toBe(1);
    expect(JSON.stringify(r.sample)).toContain("different input hashes");
    expect(evaluateHashes([run("r1", "h1", "in-a"), run("r2", "h2", "in-b")], "h2").violations).toBeGreaterThan(0);
    expect(evaluateHashes([run("r1", "h1", "in-a"), run("r2", "h1", "in-a")], "h1").violations).toBe(0);
  });

  it("G10: a rewritten approved snapshot is detected", () => {
    expect(evaluateSnapshotHashes({ 1: "aa" }, [{ revisionNo: 1, sha256: "aa" }]).violations).toBe(0);
    expect(evaluateSnapshotHashes({ 1: "aa" }, [{ revisionNo: 1, sha256: "bb" }]).violations).toBe(1);
    expect(evaluateSnapshotHashes({ 1: "aa" }, []).violations).toBe(1);
  });

  it("G7: hub sends are counted from the ledger", () => {
    const line = (seq: number, sheetRef: string, ms: number): HubLedgerEntry => ({ seq, batchRef: "B", sheetRef, sha256: "x", outcome: "sent", size: 1, httpStatus: 201, at: isoPlusMs(at, ms) });
    const once = [line(1, "s1", 0), line(2, "s2", 10)];
    expect(sendsPerSheet(once, "B")).toMatchObject({ sheets: 2, minSends: 1 });
    expect(sendsPerSheet([...once, line(3, "s1", 5), line(4, "s2", 15), line(5, "s1", 900), line(6, "s2", 910)], "B")).toMatchObject({ sheets: 2, minSends: 3 });
  });
});

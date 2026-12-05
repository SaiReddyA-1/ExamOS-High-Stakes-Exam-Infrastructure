// Fixes for the second review of the runner (G1 to G12): a check must not pass when it checked nothing,
// or when the work it checks never happened. Each test failed before its fix.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Evidence } from "../src/contract-shapes.js";
import { defOf } from "../src/invariants/catalog.js";
import { evaluateReleasedPerCandidate, evaluateScores } from "../src/invariants/inv04.js";
import type { ScoreRow, SheetRow } from "../src/invariants/inv04.js";
import { decide } from "../src/invariants/types.js";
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

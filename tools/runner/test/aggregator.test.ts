import { describe, expect, it } from "vitest";
import type { Evidence, InvariantResult } from "../src/contract-shapes.js";
import { defOf } from "../src/invariants/catalog.js";
import { checkInvariant } from "../src/invariants/index.js";
import { indexSelfChecks } from "../src/invariants/self-checks.js";
import { decide, NOT_EXERCISED } from "../src/invariants/types.js";
import type { CheckEnv } from "../src/invariants/types.js";
import { judge } from "../src/scenario.js";
import { newWorld } from "../src/world.js";

const ev = (source: Evidence["source"], checked: number, violations = 0): Evidence => ({ source, check: "c", checked, violations, sample: [] });
const inv2 = defOf("INV2");

describe("decide: PASS, FAIL, NA", () => {
  it("PASS needs every listed outside source over a non-empty population", () => {
    expect(decide(inv2, { evidence: [ev("public-api", 10), ev("runner-oracle", 10)], blockers: [] }).status).toBe("PASS");
  });

  it("a violation from any source is FAIL, even a self-check", () => {
    expect(decide(inv2, { evidence: [ev("public-api", 10), ev("runner-oracle", 10), ev("service-self-check", 5, 1)], blockers: [] }).status).toBe("FAIL");
    expect(decide(inv2, { evidence: [ev("service-self-check", 5, 2)], blockers: ["allocation unreachable"] }).status).toBe("FAIL");
  });

  it("an empty population is NA, never PASS", () => {
    const r = decide(inv2, { evidence: [ev("public-api", 0), ev("runner-oracle", 0)], blockers: [] });
    expect(r.status).toBe("NA");
    expect(r.naReason).toBe(NOT_EXERCISED);
  });

  it("a self-check alone never gives PASS when an outside source is listed", () => {
    const r = decide(inv2, { evidence: [ev("service-self-check", 1000)], blockers: [] });
    expect(r.status).toBe("NA");
    expect(r.naReason).toContain("no outside evidence from public-api, runner-oracle");
  });

  it("a missing outside source is NA even when the other one ran", () => {
    expect(decide(inv2, { evidence: [ev("public-api", 10), ev("runner-oracle", 0)], blockers: [] }).status).toBe("NA");
  });

  it("a blocked check is BLOCKED with the reason, even with clean evidence", () => {
    const r = decide(inv2, { evidence: [ev("public-api", 10), ev("runner-oracle", 10)], blockers: ["scoring unreachable"] });
    expect(r).toMatchObject({ status: "BLOCKED", blockedReason: "scoring unreachable" });
  });

  it("a check not written yet is NA and says so", () => {
    expect(decide(defOf("INV1"), { evidence: [], blockers: [], pending: "outside check not written yet (P1-G)" }).naReason).toBe("outside check not written yet (P1-G)");
  });
});

describe("self-check collector", () => {
  it("maps self-checks to evidence and treats ok=false as a violation", () => {
    const idx = indexSelfChecks([
      { service: "allocation", body: [{ id: "INV2", name: "seats within capacity", ok: false, checked: 10, violations: 0, sample: [] }] },
      { service: "payments", error: "payments unreachable: ECONNREFUSED" },
      { service: "scoring", body: { not: "an array" } },
    ]);
    expect(idx.evidence.get("INV2")).toEqual([{ source: "service-self-check", check: "allocation: seats within capacity", checked: 10, violations: 1, sample: [] }]);
    expect(idx.problems.get("payments")).toContain("unreachable");
    expect(idx.problems.get("scoring")).toBe("malformed /ops/invariants response");
  });

  it("a stub invariant still FAILs on a self-check violation, outside mustHold", async () => {
    const env = {
      world: newWorld(),
      selfChecks: indexSelfChecks([{ service: "payments", body: [{ id: "INV1", name: "one settled charge", ok: false, checked: 3, violations: 2, sample: ["o1"] }] }]),
    } as unknown as CheckEnv;
    const r = await checkInvariant(defOf("INV1"), env);
    expect(r.status).toBe("FAIL");
  });

  it("a check that throws gives BLOCKED with the reason, not PASS", async () => {
    const env = { world: newWorld(), selfChecks: indexSelfChecks([]) } as unknown as CheckEnv;
    const r = await checkInvariant(inv2, env, async () => { throw new Error("boom"); });
    expect(r).toMatchObject({ status: "BLOCKED", blockedReason: "check crashed: boom" });
  });
});

describe("judge: scenario result", () => {
  const res = (id: InvariantResult["id"], status: InvariantResult["status"]): InvariantResult => ({ id, name: id, status, evidence: [], ...(status === "NA" ? { naReason: NOT_EXERCISED } : {}) });

  it("passes when mustHold are PASS and nothing FAILs", () => {
    expect(judge(["INV2", "INV3"], [res("INV2", "PASS"), res("INV3", "PASS"), res("INV1", "NA")], null)).toEqual({ result: "PASS", reasons: [] });
  });

  it("fails when a mustHold invariant is NA", () => {
    const j = judge(["INV2", "INV3"], [res("INV2", "PASS"), res("INV3", "NA")], null);
    expect(j.result).toBe("FAIL");
    expect(j.reasons[0]).toContain("INV3 must hold but is n/a");
  });

  it("fails on a FAIL outside mustHold", () => {
    expect(judge(["INV2"], [res("INV2", "PASS"), res("INV9", "FAIL")], null)).toEqual({ result: "FAIL", reasons: ["INV9 FAIL"] });
  });

  it("fails when the scenario's own assertion failed", () => {
    expect(judge([], [], "AssertionFailed: paid twice").result).toBe("FAIL");
  });
});

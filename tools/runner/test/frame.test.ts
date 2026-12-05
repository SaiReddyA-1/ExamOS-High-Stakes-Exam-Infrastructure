import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { signToken } from "../src/auth.js";
import { parsePs, slotProcessFor, ChaosError } from "../src/chaos.js";
import { loadRunnerConfig } from "../src/config.js";
import type { InvariantResult } from "../src/contract-shapes.js";
import { createExpect, AssertionFailed } from "../src/expect.js";
import { busyQueues, parseMgmtWaitQueues, parseQueues } from "../src/quiesce.js";
import type { ScenarioOutcome } from "../src/scenario.js";
import { missingOutcome } from "../src/scenario.js";
import { resolveSelector, SelectorError } from "../src/scenarios/index.js";
import { countStatuses, fit, formatHeader, formatInvariantTable, formatRow, formatScoreboard, formatSummary } from "../src/scoreboard.js";

const inv = (id: InvariantResult["id"], status: InvariantResult["status"]): InvariantResult => ({ id, name: `name of ${id}`, status, evidence: [], ...(status === "NA" ? { naReason: "not exercised by this scenario" } : {}) });
const ten = (pass: InvariantResult["id"][], fail: InvariantResult["id"][] = []): InvariantResult[] =>
  (["INV1", "INV2", "INV3", "INV4", "INV5", "INV6", "INV7", "INV8", "INV9", "INV10"] as const).map((id) => inv(id, fail.includes(id) ? "FAIL" : pass.includes(id) ? "PASS" : "NA"));

const outcome = (over: Partial<ScenarioOutcome>): ScenarioOutcome => ({
  id: 1, title: "Pay once despite gateway faults", level: "minimum", seed: 42, scale: "small",
  faults: ["timeout", "2 callbacks", "+1h late"], evidence: {}, mustHold: ["INV1"], invariants: ten(["INV1", "INV10"]),
  result: "PASS", reasons: [], durationMs: 6200, ...over,
});

describe("scoreboard", () => {
  it("prints the header and a row exactly as PLAN.md G.1", () => {
    expect(formatHeader(42, "small")).toBe(
      "ParikshaHub scenario runner   seed 42   scale small   stack: 8 services, 7 worker kinds, 5 simulators\n\n"
      + " #   Scenario                              Faults injected                          Invariants                Result   Time");
    expect(formatRow(outcome({}))).toBe(
      " 1   Pay once despite gateway faults       timeout, 2 callbacks, +1h late           2 hold, 0 fail, 8 n/a     PASS     6.2s");
    expect(formatRow(outcome({ id: 2, title: "Allocation 20,000, rerun identical", faults: ["none (tight capacity)"], durationMs: 11800 }))).toBe(
      " 2   Allocation 20,000, rerun identical    none (tight capacity)                    2 hold, 0 fail, 8 n/a     PASS    11.8s");
  });

  it("never prints 10/10 and counts n/a honestly", () => {
    const text = formatScoreboard([outcome({})], { selector: "1", seed: 42, scale: "small", verbose: false });
    expect(text).not.toMatch(/10\/10/);
    expect(countStatuses(ten(["INV2"], ["INV3"]))).toEqual({ hold: 1, fail: 1, na: 8, blocked: 0 });
  });

  it("explains a failed row and prints the summary with the reproduce command", () => {
    const failed = outcome({ id: 4, result: "FAIL", invariants: ten(["INV8"], ["INV4"]), reasons: ["INV4 FAIL"] });
    expect(formatRow(failed).split("\n")[1]).toBe("      why: INV4 FAIL");
    expect(formatSummary([outcome({}), failed], "minimum", 42, "small")).toBe(
      " Summary: 1 of 2 passed. Invariant results: 3 hold, 1 fail, 16 n/a (n/a = not exercised by that scenario). Reproduce: runner scenario minimum --seed 42");
  });

  it("shows a scenario that is not written yet as MISSING, never as a pass", () => {
    const row = formatRow(missingOutcome(7, 42, "small"));
    expect(row).toContain("MISSING");
    expect(row).toContain("not run");
    expect(formatSummary([missingOutcome(7, 42, "medium")], "7", 42, "medium")).toContain("0 of 1 passed. 1 not written yet.");
  });

  it("truncates long cells so columns stay aligned", () => {
    expect(fit("x".repeat(60), 10)).toBe("xxxxxx... ");
    expect(fit("short", 10)).toBe("short     ");
  });

  it("verbose lists every invariant with its evidence", () => {
    const o = outcome({ invariants: [{ id: "INV2", name: "No centre and shift over capacity", status: "PASS", evidence: [{ source: "runner-oracle", check: "seats within capacity", checked: 20000, violations: 0, sample: [] }] }] });
    const text = formatScoreboard([o], { selector: "1", seed: 42, scale: "small", verbose: true });
    expect(text).toContain("      INV2  PASS  No centre and shift over capacity");
    expect(text).toContain("runner-oracle      seats within capacity: checked 20000, violations 0");
  });

  it("the invariants table has one row per invariant", () => {
    const lines = formatInvariantTable(ten([]), false).split("\n");
    expect(lines.filter((l) => /^ INV\d+ +n\/a/.test(l))).toHaveLength(10);
    expect(lines.at(-1)).toBe(" Invariant results: 0 hold, 0 fail, 10 n/a");
  });
});

describe("frame helpers", () => {
  it("tokens verify with jsonwebtoken (what the services use)", () => {
    const t = signToken({ sub: "C0000001", role: "candidate" }, "dev-only-jwt");
    expect(jwt.verify(t, "dev-only-jwt", { algorithms: ["HS256"] })).toMatchObject({ sub: "C0000001", role: "candidate" });
    expect(() => jwt.verify(t, "other", { algorithms: ["HS256"] })).toThrow();
  });

  it("config defaults to compose names and reads slot URLs", () => {
    const d = loadRunnerConfig({});
    expect(d.services.allocation).toBe("http://allocation:4003");
    expect(d.simulators.gateway).toBe("http://sim-gateway:4101");
    const s = loadRunnerConfig({ ALLOCATION_URL: "http://localhost:8003", SLOT: "4" });
    expect(s.services.allocation).toBe("http://localhost:8003");
    expect(s.slot).toBe(4);
    expect(() => loadRunnerConfig({ ALLOCATION_URL: "not a url" })).toThrow();
  });

  it("queue parsing takes exactly the /ops/queues contract shape and ignores dead letters", () => {
    const row = (name: string, ready: number, unacked: number) => ({ name, exists: true, ready, unacked, consumers: 1 });
    const q = parseQueues({ queues: [
      row("admitcard.generate", 0, 2),
      row("admitcard.generate.dlq", 7, 0),
      row("scoring.jobs", 3, 0),
      row("lookup.events", 0, 0),
    ] });
    expect(busyQueues(q).map((x) => x.name)).toEqual(["admitcard.generate", "scoring.jobs"]);
    expect(() => parseQueues([{ name: "a", messages_ready: 1 }])).toThrow();
    expect(() => parseQueues({ items: [row("a", 1, 0)] })).toThrow();
    expect(() => parseQueues("garbage")).toThrow();
  });

  it("counts a queue with no consumer unless it is named expected idle", () => {
    const q = parseQueues({ queues: [
      { name: "lookup.events", exists: true, ready: 40, unacked: 0, consumers: 0 },
      { name: "scoring.jobs", exists: true, ready: 2, unacked: 0, consumers: 1 },
      { name: "notifications.events", exists: false, ready: 0, unacked: 0, consumers: 0 },
    ] });
    expect(busyQueues(q).map((x) => x.name)).toEqual(["lookup.events", "scoring.jobs"]);
    expect(busyQueues(q, ["lookup.events"]).map((x) => x.name)).toEqual(["scoring.jobs"]);
    expect(busyQueues(parseMgmtWaitQueues([{ name: "ph.wait.5s", messages_ready: 3 }])).map((x) => x.name)).toEqual(["ph.wait.5s"]);
  });

  it("counts unpublished outbox rows as a busy pseudo queue, and an empty outbox as quiet", () => {
    const row = (name: string) => ({ name, exists: true, ready: 0, unacked: 0, consumers: 1 });
    const waiting = parseQueues({ queues: [row("scoring.jobs")], outbox: { unpublished: 3, oldestAgeMs: 1200 } }, "scoring");
    expect(busyQueues(waiting)).toEqual([{ name: "scoring.outbox", ready: 3, unacked: 0 }]);
    const quiet = parseQueues({ queues: [row("scoring.jobs")], outbox: { unpublished: 0, oldestAgeMs: null } }, "scoring");
    expect(busyQueues(quiet)).toEqual([]);
    expect(() => parseQueues({ queues: [], outbox: { unpublished: -1, oldestAgeMs: null } })).toThrow();
  });

  it("management source counts only the shared wait-tier queues", () => {
    const q = parseMgmtWaitQueues([
      { name: "ph.wait.5s", messages_ready: 2, messages_unacknowledged: 0 },
      { name: "lookup.events", messages_ready: 40, messages_unacknowledged: 0 },
      { name: "ph.wait.30s" },
    ]);
    expect(q).toEqual([{ name: "ph.wait.5s", ready: 2, unacked: 0 }, { name: "ph.wait.30s", ready: 0, unacked: 0 }]);
  });

  it("selectors resolve brief levels and reject nonsense", () => {
    expect(resolveSelector("minimum")).toEqual([1, 2, 4, 7, 10]);
    expect(resolveSelector("chaos")).toEqual(["chaos"]);
    expect(resolveSelector("11")).toEqual([11]);
    expect(resolveSelector("all")).toHaveLength(19);
    expect(() => resolveSelector("99")).toThrow(SelectorError);
  });

  it("maps compose services to slot processes and refuses shared infrastructure", () => {
    expect(slotProcessFor("admitcard-worker")).toEqual({ service: "admitcard", entry: "worker" });
    expect(slotProcessFor("ingest-worker")).toEqual({ service: "scanning", entry: "worker" });
    expect(slotProcessFor("lookup-projector")).toEqual({ service: "lookup", entry: "projector" });
    expect(slotProcessFor("sim-gateway")).toEqual({ service: "simulators", entry: "gateway" });
    expect(slotProcessFor("payments")).toEqual({ service: "payments", entry: "api" });
    expect(() => slotProcessFor("rabbitmq")).toThrow(ChaosError);
    expect(parsePs("admitcard-worker-1 pid=10 running\nadmitcard-worker-2 pid=11 stale\nadmitcard-api-1 pid=12 running\n", "admitcard", "worker"))
      .toEqual([{ name: "admitcard-worker-1", id: "10", state: "running", number: 1 }, { name: "admitcard-worker-2", id: "11", state: "stale", number: 2 }]);
  });

  it("expect counts assertions and throws AssertionFailed", () => {
    const e = createExpect();
    e(true, "fine");
    e.equal({ a: 1 }, { a: 1 }, "same");
    expect(e.count).toBe(2);
    expect(() => e.equal(1, 2, "paid once")).toThrow(AssertionFailed);
  });
});

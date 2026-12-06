// Drift found by the G1 gate runs (five scenarios, three seeds, full compose stack). Each test failed before its fix.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSimulatorClients, HUB_RUN_TIMEOUT_MS } from "../src/clients/simulators.js";
import { explainProblems } from "../src/invariants/inv07.js";
import type { KeyRecord } from "../src/world.js";

afterEach(() => vi.restoreAllMocks());

const urls = { gateway: "http://g.invalid", sms: "http://s.invalid", whatsapp: "http://w.invalid", hub: "http://h.invalid", department: "http://d.invalid" };

describe("hub upload and resume wait for the whole hub run (S7 seed 1 r2: the 15 s default timed out)", () => {
  it("gives upload and resume the long limit and other simulator calls the default", async () => {
    const timeouts: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => { timeouts.push(ms); return new AbortController().signal; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 200 }));
    const sims = createSimulatorClients(urls, "t", 15_000);
    await sims.hub.upload({ hubId: "hub-01", batchRef: "B", shiftId: "S1", candidateIds: [], seed: 1 });
    await sims.hub.resume({ hubId: "hub-01", batchRef: "B" });
    await sims.hub.ledger();
    expect(timeouts).toEqual([HUB_RUN_TIMEOUT_MS, HUB_RUN_TIMEOUT_MS, 15_000]);
    expect(HUB_RUN_TIMEOUT_MS).toBeGreaterThanOrEqual(300_000);
  });
});

// S10 seed 1 r2: scoring lists every question whose key changed (PLAN R-HD2), with delta 0.00 where this
// candidate's mark stayed the same; the oracle called each of those a violation (436 entries).

describe("INV7 explanation lists key changes that left a mark unchanged", () => {
  const marking = { correct: "4", wrong: "-1", blank: "0" };
  const k1: KeyRecord = { shiftId: "S1", keyVersion: 1, final: false, marking, items: [{ questionNo: 1, accepted: ["A"] }, { questionNo: 2, accepted: ["B"] }, { questionNo: 3, accepted: ["C"] }] };
  const k2: KeyRecord = { shiftId: "S1", keyVersion: 2, final: true, marking, items: [{ questionNo: 1, accepted: ["B"] }, { questionNo: 2, accepted: ["B"] }, { questionNo: 3, accepted: ["C"] }] };
  const keys = new Map([["S1|1", k1], ["S1|2", k2]]);
  const answers = "CBC";   // question 1: C is wrong on both keys, so its mark does not change
  const prev = { candidateId: "C0000001", shiftId: "S1", keyVersion: 1, raw: "7.00", normalised: null, rank: null };
  const next = (questions: { questionNo: number; delta: string }[]) => ({
    ...prev, keyVersion: 2, changed: true,
    explanation: { previousRevision: 1, rawBefore: "7.00", rawAfter: "7.00", normalisedBefore: null, normalisedAfter: null, normalisationNote: null,
      questions: questions.map((q) => ({ ...q, yourAnswer: answers[q.questionNo - 1], before: "-1.00", after: "-1.00" })) },
  });

  it("accepts a key-changed question listed with delta 0", () => {
    expect(explainProblems(next([{ questionNo: 1, delta: "0.00" }]) as never, prev as never, answers, keys)).toEqual([]);
  });
  it("still fails a key-changed question listed with a delta when the mark did not change", () => {
    expect(explainProblems(next([{ questionNo: 1, delta: "+1.00" }]) as never, prev as never, answers, keys)).toHaveLength(1);
  });
  it("still fails a listed question whose key and mark did not change", () => {
    expect(explainProblems(next([{ questionNo: 2, delta: "0.00" }]) as never, prev as never, answers, keys)).toEqual(["question 2 is listed but neither its key nor its mark changed"]);
  });
});

// Owner request during G1: keep every run's machine-readable record for the proof page.
import { buildReport, buildRunRecord } from "../src/report.js";
import { loadRunnerConfig } from "../src/config.js";

describe("run record (--report)", () => {
  it("carries the format, the commit and the report, and no wall-clock time", () => {
    const rec = buildRunRecord(buildReport([], "7", 2, "small"), "3cec59b");
    expect(rec).toMatchObject({ format: "examos-run/1", commit: "3cec59b", selector: "7", seed: 2, scale: "small", passed: 0, total: 0 });
    expect(JSON.stringify(rec)).not.toMatch(/"(at|startedAt|finishedAt)"/);
  });
  it("reads the commit from RUNNER_COMMIT and refuses anything that is not a git sha", () => {
    expect(loadRunnerConfig({ RUNNER_COMMIT: "3cec59b" }).commit).toBe("3cec59b");
    expect(loadRunnerConfig({}).commit).toBeNull();
    expect(() => loadRunnerConfig({ RUNNER_COMMIT: "D:/x" })).toThrow();
  });
});

// Drift found by the G1 gate runs (five scenarios, three seeds, full compose stack). Each test failed before its fix.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSimulatorClients, HUB_RUN_TIMEOUT_MS } from "../src/clients/simulators.js";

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

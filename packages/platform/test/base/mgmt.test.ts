// The management client: a purge may take far longer than a depth read (G1-lite: purging about 40,000
// persistent messages took more than 3 s, so /control/reset answered 500 and the next scenario could not start).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { createMgmtClient, MGMT_PURGE_TIMEOUT_MS, MGMT_TIMEOUT_MS } from "../../src/http/mgmt.js";

const config = { RABBITMQ_VHOST: "/", MGMT_BASE_URL: "http://mgmt.invalid", MGMT_AUTH: "Basic x" } as unknown as Config;

afterEach(() => vi.restoreAllMocks());

describe("management client timeouts", () => {
  it("gives a purge the long limit and a depth read the short one", async () => {
    const timeouts: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => { timeouts.push(ms); return new AbortController().signal; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ messages_ready: 0 }), { status: 200 }));
    const mgmt = createMgmtClient(config);
    await mgmt.purge("lookup.events");
    await mgmt.depth("lookup.events");
    expect(timeouts).toEqual([MGMT_PURGE_TIMEOUT_MS, MGMT_TIMEOUT_MS]);
    expect(MGMT_PURGE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });
});

// The management client: a purge may take far longer than a depth read (G1-lite: purging about 40,000
// persistent messages took more than 3 s, so /control/reset answered 500 and the next scenario could not start).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { HttpError } from "../../src/http/errors.js";
import { createMgmtClient, MGMT_PURGE_TIMEOUT_MS, MGMT_TIMEOUT_MS, retryRead } from "../../src/http/mgmt.js";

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

const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
const ok = () => new Response("{}", { status: 200 });

describe("management reads under an overloaded broker (G1-lite S2 r4: one 3 s timeout gave /ops/queues a 500)", () => {
  it("retries a timed-out read and returns the later answer", async () => {
    let calls = 0;
    const res = await retryRead("GET queue q", async () => { calls++; if (calls < 3) throw timeoutError(); return ok(); }, [1, 1]);
    expect(res.status).toBe(200);
    expect(calls).toBe(3);
  });

  it("retries 502 to 504 but not other answers", async () => {
    let calls = 0;
    expect((await retryRead("GET queue q", async () => { calls++; return new Response("", { status: calls === 1 ? 503 : 404 }); }, [1, 1])).status).toBe(404);
    expect(calls).toBe(2);
  });

  it("fails with a clear 500 MGMT_UNAVAILABLE after the last attempt, never a 503 that reads as a stopped service", async () => {
    let calls = 0;
    const err = await retryRead("GET queue payments.events", async () => { calls++; throw timeoutError(); }, [1, 1]).catch((e: unknown) => e);
    expect(calls).toBe(3);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(500);
    expect((err as HttpError).code).toBe("MGMT_UNAVAILABLE");
    expect((err as HttpError).message).toContain("GET queue payments.events after 3 attempts");
  });

  it("does not retry an error that is not transient", async () => {
    let calls = 0;
    await expect(retryRead("GET queue q", async () => { calls++; throw new RangeError("bug"); }, [1, 1])).rejects.toThrow("bug");
    expect(calls).toBe(1);
  });
});

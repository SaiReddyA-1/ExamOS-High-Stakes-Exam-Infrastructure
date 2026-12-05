import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clock, every, rateLimit, redis } from "../../src/index.js";
import { authHeaders, jsonLines, runChild, startTestApp, waitFor, type TestApp } from "./helpers.js";

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp({});
});

afterAll(async () => {
  await fetch(`${app.base}/control/faults`, { method: "PUT", headers: authHeaders(), body: "{}" });
  await app.close();
});

async function put(plan: object): Promise<void> {
  const res = await fetch(`${app.base}/control/faults`, { method: "PUT", headers: authHeaders(), body: JSON.stringify(plan) });
  expect(res.status).toBe(200);
}

describe("rateLimit", () => {
  it("allows up to the limit in one second and refuses the rest", async () => {
    const key = `b2test:${clock.realNow()}`;
    // a window can roll over mid-test, so count how many of 20 calls pass within one second
    const results: boolean[] = [];
    for (let i = 0; i < 20; i++) results.push(await rateLimit(key, 5));
    const allowed = results.filter(Boolean).length;
    expect(allowed).toBeGreaterThanOrEqual(5);
    expect(allowed).toBeLessThanOrEqual(10);
    expect(results.slice(0, 5).every(Boolean) || allowed >= 5).toBe(true);
  });

  it("uses the process's own Redis database", async () => {
    await rateLimit("b2test:db", 1);
    const keys = await redis.keys("ph:rl:b2test:db:*");
    expect(keys.length).toBeGreaterThan(0);
  });
});

describe("every", () => {
  it("runs on a real-time interval, one at a time, in a new trace each time, and survives errors", async () => {
    const traces: string[] = [];
    let calls = 0;
    const { currentTraceId } = await import("../../src/index.js");
    const stop = every("b2test.tick", 30, async () => {
      calls += 1;
      traces.push(currentTraceId());
      if (calls === 2) throw new Error("tick failure");
      await new Promise((r) => setTimeout(r, 40));
    });
    await waitFor(async () => calls >= 4, 3000, 20);
    stop();
    const seen = calls;
    await new Promise((r) => setTimeout(r, 120));
    expect(calls).toBe(seen);
    expect(new Set(traces).size).toBe(traces.length);
  });
});

describe("fault plan and crashPoint", () => {
  it("stores and returns the plan", async () => {
    await put({ crashPoint: "b2.somewhere", afterJobs: 3 });
    const res = await fetch(`${app.base}/control/faults`, { headers: authHeaders() });
    expect(await res.json()).toEqual({ crashPoint: "b2.somewhere", afterJobs: 3 });
    await put({});
  });

  it("does nothing when the plan names another point", async () => {
    await put({ crashPoint: "other.point" });
    const child = runChild("crash-child.ts", { CRASH_POINT: "test.point" });
    const out = jsonLines(child);
    await waitFor(async () => out.lines.length >= 5, 5000, 50);
    expect(child.exitCode).toBeNull();
    child.kill();
    await put({});
  });

  it("kills the process with SIGKILL after afterJobs visits, once", async () => {
    await put({ crashPoint: "test.point", afterJobs: 3 });
    const child = runChild("crash-child.ts", { CRASH_POINT: "test.point" });
    const out = jsonLines(child);
    const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.on("exit", (code, signal) => resolve({ code, signal }));
    });
    // On Windows a process killed with process.kill(pid, "SIGKILL") reports exit code 1 and no signal name.
    expect(exit.signal === "SIGKILL" || exit.code === 1).toBe(true);
    expect(out.lines.length).toBe(3);
    // the plan was consumed by the process that died
    const res = await fetch(`${app.base}/control/faults`, { headers: authHeaders() });
    expect(await res.json()).toEqual({});
  });

  it("with two processes only one dies", async () => {
    await put({ crashPoint: "test.point", afterJobs: 5 });
    const a = runChild("crash-child.ts", { CRASH_POINT: "test.point" });
    const b = runChild("crash-child.ts", { CRASH_POINT: "test.point" });
    const exits = await Promise.all(
      [a, b].map(
        (c) => new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 4000);
          c.on("exit", (code, signal) => {
            clearTimeout(timer);
            resolve(signal === "SIGKILL" || code === 1);
          });
        }),
      ),
    );
    a.kill();
    b.kill();
    expect(exits.filter(Boolean).length).toBe(1);
  });
});

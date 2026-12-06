// Drift found on the first run against the full compose stack (G1-lite). Each test failed before its fix.
import { describe, expect, it } from "vitest";
import { SERVICE_NAMES } from "../src/config.js";
import { loadRunnerConfig } from "../src/config.js";
import { HttpStatusError } from "../src/clients/http.js";
import { checkInv3 } from "../src/invariants/inv03.js";
import { checkInv10 } from "../src/invariants/inv10.js";
import { quiesce, SOURCE_FAILURE_LIMIT } from "../src/quiesce.js";
import { isPendingRoute } from "../src/invariants/types.js";
import type { CheckEnv } from "../src/invariants/types.js";
import { applicationKey } from "../src/scenarios/lib/flows.js";
import { pool } from "../src/scenarios/lib/util.js";
import { newWorld } from "../src/world.js";

// Registration's own rule for the Idempotency-Key header (services/registration/src/routes/applications.ts).
const REGISTRATION_KEY = /^[A-Za-z0-9._:-]{8,100}$/;

describe("application idempotency key", () => {
  it("is accepted by registration for the first applicant of every tag and seed", () => {
    for (const tag of ["s01", "s02", "s04", "s07", "s10", "demo"]) {
      for (const seed of [0, 1, 42, 0xffffffff]) {
        for (const index of [1, 9, 10, 20_000]) expect(applicationKey(tag, seed, index)).toMatch(REGISTRATION_KEY);
      }
    }
  });

  it("is the same for a retried call and differs per applicant, seed and scenario", () => {
    expect(applicationKey("s01", 1, 1)).toBe(applicationKey("s01", 1, 1));
    const keys = new Set([applicationKey("s01", 1, 1), applicationKey("s01", 1, 11), applicationKey("s01", 11, 1), applicationKey("s02", 1, 1)]);
    expect(keys.size).toBe(4);
  });
});

describe("pool", () => {
  it("takes no new item after a failure and rejects after the calls in flight settle", async () => {
    const started: number[] = [];
    let inFlight = 0;
    let settledAfterReject = false;
    const items = Array.from({ length: 1000 }, (_, i) => i);
    const run = pool(items, 4, async (i) => {
      started.push(i);
      inFlight++;
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (i === 2) throw new Error("boom");
      return i;
    });
    await expect(run).rejects.toThrow("boom");
    settledAfterReject = inFlight === 0;
    await new Promise((r) => setTimeout(r, 50));
    expect(settledAfterReject).toBe(true);
    expect(started.length).toBeLessThan(10);
  });

  it("returns results in item order", async () => {
    expect(await pool([3, 1, 2], 2, async (x) => x * 10)).toEqual([30, 10, 20]);
  });
});

describe("later-wave routes (RUNNER_PENDING_ROUTES)", () => {
  it("parses the list and matches a whole service or one route and the paths below it", () => {
    const pending = loadRunnerConfig({ RUNNER_PENDING_ROUTES: "lookup, scoring:/me/objections" }).pendingRoutes;
    expect(pending).toEqual(["lookup", "scoring:/me/objections"]);
    expect(isPendingRoute(pending, "lookup", "/me/status")).toBe(true);
    expect(isPendingRoute(pending, "scoring", "/me/objections")).toBe(true);
    expect(isPendingRoute(pending, "scoring", "/me/objections/x?y=1")).toBe(true);
    expect(isPendingRoute(pending, "scoring", "/me/objectionsx")).toBe(false);
    expect(isPendingRoute(pending, "scoring", "/admin/scores")).toBe(false);
    expect(isPendingRoute(undefined, "lookup", "/me/status")).toBe(false);
  });

  // A fake stack: lookup and notifications have no routes yet; scoring has no objections; the rest refuse correctly.
  function fakeEnv(pendingRoutes: string[], lookupVerifyMissing = true): CheckEnv {
    const missing = { status: 404, body: { error: { code: "ROUTE_NOT_FOUND" } }, headers: new Headers() };
    const answer = (service: string, method: string, path: string) => {
      if (service === "lookup" || service === "notifications" || path.startsWith("/me/objections")) return missing;
      if (path === "/auth/login") return { status: 401, body: {}, headers: new Headers() };
      if (path.startsWith("/me/")) return { status: 200, body: { candidateId: "C0000001" }, headers: new Headers() };
      if (path.startsWith("/orders/")) return { status: 404, body: { error: { code: "NOT_FOUND" } }, headers: new Headers() };
      return { status: method === "GET" && path.startsWith("/admin") ? 403 : 401, body: {}, headers: new Headers() };
    };
    const api = Object.fromEntries(SERVICE_NAMES.map((name) => [name, {
      http: { request: async (method: string, path: string, opts: { token?: string | null } = {}) => (opts.token && path.startsWith("/me/") && opts.token.length < 20 ? { status: 401, body: {}, headers: new Headers() } : answer(name, method, path)) },
      verify: async () => (lookupVerifyMissing ? missing : { status: 200, body: { valid: true, extra: 1 }, headers: new Headers() }),
    }]));
    const world = newWorld();
    world.probe = {
      a: { candidateId: "C0000001", orderIds: [], sheetIds: [], qrTokens: [], objects: [] },
      b: { candidateId: "C0000002", orderIds: ["o-b"], sheetIds: [], qrTokens: ["qr-token-of-b"], objects: [] },
    };
    return { api, sims: {}, s3: { anonymousStatus: async () => 403 }, world, selfChecks: { evidence: new Map(), problems: new Map() }, candidateToken: (id: string) => `signed-token-for-${id}-long`, pendingRoutes } as unknown as CheckEnv;
  }

  it("without the list a missing route blocks INV10, and a router 404 on verify is not counted as a verify answer", async () => {
    const out = await checkInv10(fakeEnv([]));
    expect(out.blockers.some((b) => b.includes("lookup GET /me/status"))).toBe(true);
    expect(out.blockers.some((b) => b.includes("/public/verify"))).toBe(true);
    const verify = out.evidence.find((e) => e.check.startsWith("QR verify"));
    expect(verify?.checked).toBe(0);
    expect(verify?.violations).toBe(0);
  });

  it("with the list the later-wave routes become notes, and every built route is still probed", async () => {
    const out = await checkInv10(fakeEnv(["lookup", "notifications", "scoring:/me/objections"]));
    expect(out.blockers).toEqual([]);
    expect(out.notes?.some((n) => n.includes("lookup GET /me/status not checked"))).toBe(true);
    const probes = out.evidence.find((e) => e.check.startsWith("candidate A asks"));
    expect(probes?.checked).toBeGreaterThan(5);
  });

  it("a listed route that does answer is judged as usual", async () => {
    const out = await checkInv10(fakeEnv(["lookup"], false));
    const verify = out.evidence.find((e) => e.check.startsWith("QR verify"));
    expect(verify?.checked).toBe(1);
    expect(verify?.violations).toBe(1);
  });
});

describe("quiesce under an overloaded stack", () => {
  const quietQueues = { queues: [{ name: "payments.events", exists: true, ready: 0, unacked: 0, consumers: 1 }] };
  const opts = { mgmt: null, timeoutMs: 60_000, stableMs: 0, intervalMs: 1, log: () => undefined };
  const err500 = () => new HttpStatusError("payments GET /ops/queues", 500, { error: { code: "INTERNAL" } });

  it("one 500 from a service's /ops/queues is tried again, and that poll never counts as quiet", async () => {
    let calls = 0;
    const services = { payments: { queues: async () => { calls++; if (calls === 1) throw err500(); return quietQueues; } } } as never;
    const out = await quiesce({ services, ...opts });
    expect(calls).toBeGreaterThanOrEqual(3);   // the failed poll, then two quiet polls in a row
    expect(out.polls).toBeGreaterThanOrEqual(3);
  });

  it("a source that keeps failing ends the wait with a clear error naming it", async () => {
    let calls = 0;
    const services = { payments: { queues: async () => { calls++; throw err500(); } } } as never;
    await expect(quiesce({ services, ...opts })).rejects.toThrow(/payments queue depths failed 5 polls in a row/);
    expect(calls).toBe(SOURCE_FAILURE_LIMIT);
  });

  it("a stopped service (unreachable) is still skipped, but an error answer is never read as quiet", async () => {
    let calls = 0;
    const services = {
      payments: { queues: async () => { calls++; throw err500(); } },
      registration: { queues: async () => quietQueues },
    } as never;
    await expect(quiesce({ services, ...opts })).rejects.toThrow(/payments/);
    expect(calls).toBe(SOURCE_FAILURE_LIMIT);
  });
});

describe("INV3 coverage needs an allocation", () => {
  const env = (active: unknown[], unplaced: unknown[], runs = 0): CheckEnv => {
    const world = newWorld();
    world.candidateIds.push("C0000001", "C0000002");
    for (let i = 0; i < runs; i++) world.allocationRuns.push({ runId: `r${i}`, kind: "full", storedHash: "h", exportHash: "h", inputEpoch: 1 });
    return { api: { allocation: { assignments: async () => active, unplaced: async () => unplaced } }, world } as unknown as CheckEnv;
  };
  const seat = { candidateId: "C0000001", centreId: "c", shiftId: "S1", seatNo: 1, seatType: "general", status: "active" };

  it("registered candidates and no allocation at all: not exercised, no false violations", async () => {
    const out = await checkInv3(env([], []));
    expect(out.evidence.find((e) => e.check.startsWith("one active seat"))).toBeUndefined();
    expect(out.empty).toContain("allocation never ran");
  });

  it("an allocation that left someone out is still a violation, even if the runner did not record the run", async () => {
    const out = await checkInv3(env([seat], []));
    const cov = out.evidence.find((e) => e.check.startsWith("one active seat"));
    expect(cov?.checked).toBe(2);
    expect(cov?.violations).toBe(1);
  });

  it("a recorded run with an empty export is checked (everyone missing)", async () => {
    const out = await checkInv3(env([], [], 1));
    expect(out.evidence.find((e) => e.check.startsWith("one active seat"))?.violations).toBe(2);
  });
});

// Drift found on the first run against the full compose stack (G1-lite). Each test failed before its fix.
import { describe, expect, it } from "vitest";
import { applicationKey } from "../src/scenarios/lib/flows.js";
import { pool } from "../src/scenarios/lib/util.js";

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

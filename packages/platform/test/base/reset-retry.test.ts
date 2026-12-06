// G1, scenario 7 seed 1 r1: /control/reset on scoring answered 500 "deadlock detected", because the reset
// TRUNCATE met a scoring worker holding a lock on one of its tables. The reset now tries again.
import { describe, expect, it } from "vitest";
import { truncateWithRetry } from "../../src/http/control.js";

const pgError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });

function fakePool(failures: readonly unknown[]) {
  let calls = 0;
  return {
    get calls() { return calls; },
    query: async () => {
      const f = failures[calls++];
      if (f !== undefined) throw f;
      return { rows: [] };
    },
  };
}

const noWait = async () => undefined;

describe("reset truncate under lock conflicts", () => {
  it("tries again after a deadlock and after a lock timeout", async () => {
    const pool = fakePool([pgError("40P01"), pgError("55P03")]);
    const attempt = await truncateWithRetry(pool as never, "TRUNCATE x", 5, noWait);
    expect(attempt).toBe(3);
    expect(pool.calls).toBe(3);
  });

  it("gives up after the last attempt with the database error", async () => {
    const pool = fakePool([pgError("40P01"), pgError("40P01"), pgError("40P01")]);
    await expect(truncateWithRetry(pool as never, "TRUNCATE x", 3, noWait)).rejects.toThrow("pg 40P01");
    expect(pool.calls).toBe(3);
  });

  it("does not retry any other error", async () => {
    const pool = fakePool([pgError("42P01")]);
    await expect(truncateWithRetry(pool as never, "TRUNCATE x", 5, noWait)).rejects.toThrow("pg 42P01");
    expect(pool.calls).toBe(1);
  });

  it("waits longer before each new attempt", async () => {
    const waits: number[] = [];
    const pool = fakePool([pgError("40P01"), pgError("40P01")]);
    await truncateWithRetry(pool as never, "TRUNCATE x", 5, async (ms) => { waits.push(ms); });
    expect(waits).toEqual([250, 500]);
  });
});

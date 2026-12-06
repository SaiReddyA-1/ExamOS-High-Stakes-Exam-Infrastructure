// G1, scenario 7 seed 1 r1: after the load test had cached about 100,000 results, lookup's /control/reset
// answered 500 (KEYS, then one DEL with every key spread into its arguments: call stack overflow).
import { describe, expect, it } from "vitest";
import { deleteMatching } from "../src/reset.js";

function fakeRedis(keys: string[], pageSize: number) {
  const store = new Set(keys);
  const unlinkSizes: number[] = [];
  return {
    store,
    unlinkSizes,
    scan: async (cursor: string, _m: string, pattern: string) => {
      const prefix = pattern.replace(/\*$/, "");
      const all = [...keys].filter((k) => k.startsWith(prefix));
      const start = Number(cursor);
      const page = all.slice(start, start + pageSize);
      const next = start + pageSize >= all.length ? "0" : String(start + pageSize);
      return [next, page] as [string, string[]];
    },
    unlink: async (...ks: string[]) => {
      unlinkSizes.push(ks.length);
      let n = 0;
      for (const k of ks) if (store.delete(k)) n++;
      return n;
    },
  };
}

describe("lookup reset deletes cached keys in batches", () => {
  it("deletes 100,000 matching keys without one huge call and leaves other keys", async () => {
    const keys = [...Array.from({ length: 100_000 }, (_, i) => `res:1:C${i}`), "lf:C1", "ph:clock:offset_ms"];
    const r = fakeRedis(keys, 1000);
    const deleted = await deleteMatching(r as never, "res:*");
    expect(deleted).toBe(100_000);
    expect([...r.store]).toEqual(["lf:C1", "ph:clock:offset_ms"]);
    expect(Math.max(...r.unlinkSizes)).toBeLessThanOrEqual(500);
  });

  it("does nothing when no key matches", async () => {
    const r = fakeRedis(["ph:clock:offset_ms"], 1000);
    expect(await deleteMatching(r as never, "res:*")).toBe(0);
    expect(r.unlinkSizes).toEqual([]);
  });
});

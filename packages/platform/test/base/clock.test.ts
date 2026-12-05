import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";
import { clock, initClock, stopClock } from "../../src/clock.js";

const HOUR = 3_600_000;

/** A Redis stand-in whose GET answers only when the test says so, to order a poll against a write. */
function slowRedis(initial: string | null) {
  let value = initial;
  const pending: ((v: string | null) => void)[] = [];
  const fake = {
    get: (_key: string) => new Promise<string | null>((resolve) => pending.push(resolve)),
    set: async (_key: string, v: string, nx?: "NX") => {
      if (nx && value !== null) return null;
      value = v;
      return "OK";
    },
  };
  return {
    redis: fake as unknown as Redis,
    value: () => value,
    /** Answers the oldest waiting GET with what it would have read back then. */
    answer: (v: string | null) => pending.shift()?.(v),
    del: () => {
      value = null;
    },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

afterEach(() => stopClock());

describe("clock poll against a local write", () => {
  it("drops a poll that read the old offset before /control/clock wrote a new one", async () => {
    const r = slowRedis(String(HOUR));
    initClock({ mode: "controllable", redis: () => r.redis });
    await clock.setOffset(HOUR);
    // A poll is in flight and read the hour; the reset lands before that answer is applied.
    const stale = String(HOUR);
    await clock.setOffset(0);
    r.answer(stale);
    await settle();
    expect(clock.offset()).toBe(0);

  });

  it("still restores its offset when the key disappears with no write in between", async () => {
    const r = slowRedis(String(HOUR));
    initClock({ mode: "controllable", redis: () => r.redis });
    r.answer(String(HOUR));
    await settle();
    expect(clock.offset()).toBe(HOUR);
    // The next poll (a fresh GET) finds the key gone and writes the offset back.
    await new Promise((res) => setTimeout(res, 300));
    r.del();
    r.answer(null);
    await settle();
    expect(clock.offset()).toBe(HOUR);
    expect(r.value()).toBe(String(HOUR));
  });
});

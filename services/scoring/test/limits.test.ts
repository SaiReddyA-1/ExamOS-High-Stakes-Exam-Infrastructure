import { describe, expect, it } from "vitest";
import { chunkSweepVerdict, waitVerdict } from "../src/domain/limits.js";

describe("waitVerdict", () => {
  const base = { complete: false, overshoot: false, waitedMs: 1_000, limitMs: 60_000 };
  it("wakes a complete step, keeps waiting within the limit", () => {
    expect(waitVerdict({ ...base, complete: true })).toBe("wake");
    expect(waitVerdict(base)).toBe("keep");
  });
  it("fails a step that waited past the limit", () => {
    expect(waitVerdict({ ...base, waitedMs: 60_000 })).toBe("timeout");
  });
  it("fails at once when more sheets arrived than the closed intake promised", () => {
    expect(waitVerdict({ ...base, overshoot: true })).toBe("overshoot");
  });
});

describe("chunkSweepVerdict", () => {
  it("re-enqueues until the cap, then gives up", () => {
    expect(chunkSweepVerdict(0, 5)).toBe("requeue");
    expect(chunkSweepVerdict(4, 5)).toBe("requeue");
    expect(chunkSweepVerdict(5, 5)).toBe("give_up");
  });
});

// /ops/queues depth: the management API's statistics lag (G1-lite S4: 0 ready for more than 5 s while 1,600
// seat.assigned messages waited, so the runner started the card run before admitcard had every seat).
import { describe, expect, it } from "vitest";
import { mergeReady } from "../../src/http/ops.js";

describe("queue depth merge", () => {
  const stale = { exists: true, ready: 0, unacked: 0, consumers: 1 };
  it("the exact broker count wins when the statistics still read 0", () => {
    expect(mergeReady(stale, 1600)).toEqual({ ...stale, ready: 1600 });
  });
  it("the statistics win when they are larger (the exact read raced a consumer)", () => {
    expect(mergeReady({ ...stale, ready: 40 }, 12).ready).toBe(40);
  });
  it("no exact count leaves the statistics as they are", () => {
    expect(mergeReady(stale, null)).toEqual(stale);
  });
});

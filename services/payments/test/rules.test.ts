import { describe, expect, it } from "vitest";
import { checkDelayMs } from "../src/domain/backoff.js";
import { notFoundMeansFailed, planPay, type AttemptSummary } from "../src/domain/pay-rules.js";

const attempt = (attemptNo: number, status: AttemptSummary["status"]): AttemptSummary => ({ attemptId: `a${attemptNo}`, attemptNo, status });

describe("planPay", () => {
  it.each([
    ["created", [], { kind: "new_attempt", attemptNo: 1 }],
    ["pending", [attempt(1, "pending")], { kind: "reuse", attemptId: "a1" }],
    ["created", [attempt(1, "failed")], { kind: "new_attempt", attemptNo: 2 }],
    ["created", [attempt(1, "failed"), attempt(2, "failed")], { kind: "new_attempt", attemptNo: 3 }],
    ["pending", [attempt(1, "failed"), attempt(2, "pending")], { kind: "reuse", attemptId: "a2" }],
    ["paid", [attempt(1, "succeeded")], { kind: "already_paid" }],
    ["waived", [], { kind: "already_paid" }],
    ["created", [attempt(1, "succeeded")], { kind: "blocked" }],
  ] as const)("order %s with %j gives %j", (status, attempts, expected) => {
    expect(planPay(status, [...attempts])).toEqual(expected);
  });
});

describe("notFoundMeansFailed", () => {
  it.each([
    [1, 100_000, false],
    [2, 5_000, false],
    [2, 6_000, false],
    [2, 6_001, true],
    [5, 60_000, true],
  ])("%i not found answers after %i ms real time gives %s", (checks, age, expected) => {
    expect(notFoundMeansFailed(checks, age, 2, 3000)).toBe(expected);
  });
});

describe("checkDelayMs", () => {
  const minute = 60_000;
  it.each([
    [0, 1, 2 * minute],
    [1, 1, 4 * minute],
    [2, 1, 8 * minute],
    [3, 1, 16 * minute],
    [10, 1, 60 * minute],
    [0, 0, 1 * minute],
    [2, 0.5, 6 * minute],
  ])("check %i with random %f waits %i ms", (n, unit, expected) => {
    expect(checkDelayMs(n, 2 * minute, 60 * minute, unit)).toBe(expected);
  });

  it("never exceeds the cap and never drops below half of the step", () => {
    for (let n = 0; n < 40; n += 1) {
      const d = checkDelayMs(n, 2 * minute, 60 * minute, 0.99);
      expect(d).toBeLessThanOrEqual(60 * minute);
      expect(d).toBeGreaterThanOrEqual(minute);
    }
  });
});

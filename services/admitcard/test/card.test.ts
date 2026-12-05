import { describe, expect, it } from "vitest";
import { cardObjectKey, isLostJob, jobAction, maskName, MAX_SWEEP_ATTEMPTS, newQrToken, verifyUrl } from "../src/domain/card.js";

describe("maskName", () => {
  it.each([
    ["Asha Rao", "A*** R**"],
    ["  Ravi   Kumar  Singh ", "R*** K**** S****"],
    ["X", "X"],
    ["", ""],
  ])("masks %j", (input, expected) => {
    expect(maskName(input)).toBe(expected);
  });
});

describe("cardObjectKey and verifyUrl", () => {
  it("derives the key from candidate and version only", () => {
    expect(cardObjectKey("C0000123", 2)).toBe("C0000123/v2.pdf");
  });
  it("joins the base url and token", () => {
    expect(verifyUrl("http://localhost:8080", "abc")).toBe("http://localhost:8080/verify/abc");
  });
});

describe("newQrToken", () => {
  it("is 128 bits as 22 base64url characters and does not repeat", () => {
    const tokens = new Set(Array.from({ length: 500 }, () => newQrToken()));
    expect(tokens.size).toBe(500);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("jobAction", () => {
  it.each([
    [{ status: "done", cardVersion: 1, newestIssuedVersion: 1 }, "skip_done"],
    [{ status: "done", cardVersion: 1, newestIssuedVersion: 2 }, "skip_done"],
    [{ status: "pending", cardVersion: 1, newestIssuedVersion: 2 }, "obsolete"],
    [{ status: "pending", cardVersion: 2, newestIssuedVersion: 1 }, "generate"],
    [{ status: "pending", cardVersion: 1, newestIssuedVersion: 0 }, "generate"],
    [{ status: "pending", cardVersion: 1, newestIssuedVersion: 1 }, "generate"],
  ] as const)("%j gives %s", (facts, expected) => {
    expect(jobAction({ ...facts })).toBe(expected);
  });
});

describe("isLostJob", () => {
  const stale = 120;
  const empty = { ready: 0, unacked: 0 };
  const busy = { ready: 500, unacked: 4 };
  it.each([
    ["young job is never lost", { secondsSinceEnqueued: 30, secondsSinceStarted: null, attempts: 0 }, empty, false, false],
    ["old job, queue busy, never started: only slow", { secondsSinceEnqueued: 600, secondsSinceStarted: null, attempts: 0 }, busy, false, false],
    ["old job, queue empty, never started: lost", { secondsSinceEnqueued: 600, secondsSinceStarted: null, attempts: 0 }, empty, false, true],
    ["old job, queue empty but the outbox still holds jobs: relay is behind", { secondsSinceEnqueued: 600, secondsSinceStarted: null, attempts: 0 }, empty, true, false],
    ["worker started it long ago and went silent: lost even with a busy queue", { secondsSinceEnqueued: 600, secondsSinceStarted: 200, attempts: 1 }, busy, false, true],
    ["worker started it a moment ago: in progress", { secondsSinceEnqueued: 600, secondsSinceStarted: 5, attempts: 1 }, empty, false, false],
    ["too many attempts: left visible, not resent", { secondsSinceEnqueued: 600, secondsSinceStarted: null, attempts: MAX_SWEEP_ATTEMPTS }, empty, false, false],
  ] as const)("%s", (_name, facts, depth, outbox, expected) => {
    expect(isLostJob({ ...facts }, depth, outbox, stale)).toBe(expected);
  });
});

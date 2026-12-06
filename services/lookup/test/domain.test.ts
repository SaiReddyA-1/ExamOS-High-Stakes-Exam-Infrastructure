import { describe, expect, it } from "vitest";
import type { Envelope } from "@ph/contracts";
import { dobHash, sameHash } from "../src/domain/dob.js";
import { isPublished, nextPublishAt, publishedRevisions } from "../src/domain/gate.js";
import { maskName, maskPhone } from "../src/domain/mask.js";
import { candidateIdOf, rng, syntheticBody, syntheticDob } from "../src/domain/synthetic.js";
import { timelineFact } from "../src/domain/timeline.js";
import { summarise, totalsOf } from "../src/read/proof.js";

describe("dob hash", () => {
  it("is stable, keyed and bound to the candidate id", () => {
    const a = dobHash("pepper", "C0000001", "1990-01-01");
    expect(a).toBe(dobHash("pepper", "C0000001", "1990-01-01"));
    expect(a).not.toBe(dobHash("other", "C0000001", "1990-01-01"));
    expect(a).not.toBe(dobHash("pepper", "C0000002", "1990-01-01"));
    expect(a).not.toContain("1990");
  });
  it.each([
    ["same", true],
    ["different", false],
  ])("compares %s hashes", (_name, same) => {
    const a = dobHash("p", "C0000001", "1990-01-01");
    const b = same ? a : dobHash("p", "C0000001", "1990-01-02");
    expect(sameHash(a, b)).toBe(same);
  });
  it("never matches a malformed stored value", () => {
    expect(sameHash("-", dobHash("p", "C0000001", "1990-01-01"))).toBe(false);
    expect(sameHash("", "")).toBe(false);
  });
});

describe("publish gate", () => {
  const at = (s: string) => Date.parse(s);
  const rev = (revisionNo: number, publishAt: string, loaded = true) => ({ revisionNo, publishAt, loaded });
  it.each([
    ["one second before", "2026-12-06T10:00:00Z", "2026-12-06T09:59:59Z", false],
    ["at the minute", "2026-12-06T10:00:00Z", "2026-12-06T10:00:00Z", true],
    ["after", "2026-12-06T10:00:00Z", "2026-12-06T10:00:01Z", true],
  ])("revision %s", (_n, publishAt, now, expected) => {
    expect(isPublished(rev(1, publishAt), at(now))).toBe(expected);
  });
  it("a revision that is not loaded is never published", () => {
    expect(isPublished(rev(1, "2020-01-01T00:00:00Z", false), at("2026-01-01T00:00:00Z"))).toBe(false);
  });
  it("lists published revisions in order and finds the next publish minute", () => {
    const all = [rev(2, "2026-12-06T12:00:00Z"), rev(1, "2026-12-06T10:00:00Z"), rev(3, "2026-12-07T10:00:00Z")];
    const now = at("2026-12-06T13:00:00Z");
    expect(publishedRevisions(all, now).map((r) => r.revisionNo)).toEqual([1, 2]);
    expect(nextPublishAt(all, now)).toBe("2026-12-07T10:00:00Z");
    expect(nextPublishAt(all, at("2027-01-01T00:00:00Z"))).toBeNull();
  });
});

describe("masking", () => {
  it("keeps the first letter of every word", () => {
    expect(maskName("Asha Rao")).toBe("A*** R**");
    expect(maskName("  Ravi ")).toBe("R***");
    expect(maskName("")).toBe("");
  });
  it("keeps the last four digits of a phone", () => {
    expect(maskPhone("+91 90000 01234")).toBe("XXXXXXXX1234");
    expect(maskPhone("12")).toBe("12");
  });
});

describe("synthetic data", () => {
  it("follows the contract for the date of birth", () => {
    expect(syntheticDob(0)).toBe("1990-01-01");
    expect(syntheticDob(1)).toBe("1990-01-02");
    expect(syntheticDob(9000)).toBe("1990-01-01");
    expect(syntheticDob(31)).toBe("1990-02-01");
    expect(candidateIdOf(42)).toBe("C0000042");
  });
  it("matches the calendar for every one of the 9,000 days", () => {
    const d = new Date(0);
    for (let n = 0; n < 9000; n += 1) {
      d.setTime(Date.UTC(1990, 0, 1) + n * 86_400_000);
      expect(syntheticDob(n)).toBe(d.toISOString().slice(0, 10));
    }
  });
  it("is deterministic for a seed and changes with it", () => {
    expect(syntheticBody(7, 1, 100)).toEqual(syntheticBody(7, 1, 100));
    expect(syntheticBody(7, 1, 100)).not.toEqual(syntheticBody(7, 2, 100));
    const a = rng(5);
    const b = rng(5);
    expect([a(), a()]).toEqual([b(), b()]);
  });
  it("marks add up and are written with two places", () => {
    for (let n = 1; n <= 200; n += 1) {
      const { entry } = syntheticBody(n, 9, 200);
      expect(entry.correct + entry.wrong + entry.blank).toBe(150);
      expect(entry.raw).toMatch(/^-?\d+\.\d{2}$/);
      expect(entry.normalised).toMatch(/^-?\d+\.\d{2}$/);
    }
  });
});

const env = (type: string, payload: Record<string, unknown>): Envelope => ({
  id: "11111111-1111-4111-8111-111111111111", type, version: 1, occurredAt: "2026-12-06T10:00:00.000Z",
  producer: "x", traceId: "t", subject: "s", payload,
});

describe("timeline facts", () => {
  it("never carries answers, phone or date of birth", () => {
    const read = timelineFact(env("sheet.read", { sheetId: "S1", candidateId: "C0000001", shiftId: "S1", answers: "A".repeat(150), source: "machine", sha256: "x" }), () => null);
    expect(JSON.stringify(read)).not.toContain("AAAA");
    const confirmed = timelineFact(env("application.confirmed", { candidateId: "C0000001", name: "Asha", dob: "1990-01-01", phone: "9000000000" }), () => null);
    expect(confirmed?.summary).toEqual({});
  });
  it("carries the seat facts the status page reads", () => {
    const fact = timelineFact(
      env("seat.assigned", {
        candidateId: "C0000001", assignmentVersion: 1, seatNo: 12, seatType: "general", reason: "initial",
        centre: { id: "K1", name: "North School", address: "1 Road", district: "D1" },
        shift: { id: "S2", date: "2026-12-20", reportingTime: "08:00" },
      }),
      () => null,
    );
    expect(fact?.summary).toMatchObject({ centreName: "North School", shiftId: "S2", seatNo: 12 });
  });
  it("finds the owner of a resolved sheet through the caller, and skips events with no candidate", () => {
    expect(timelineFact(env("sheet.review.resolved", { sheetId: "SH1", outcome: "keyed", reason: null }), () => "C0000009")?.candidateId).toBe("C0000009");
    expect(timelineFact(env("sheet.review.resolved", { sheetId: "SH1", outcome: "void", reason: "x" }), () => null)).toBeNull();
    expect(timelineFact(env("key.published", { shiftId: "S1" }), () => null)).toBeNull();
  });
});

describe("public invariants summary", () => {
  it("keeps counts and verdicts and drops the sample rows", () => {
    const s = summarise("scoring", [
      { id: "INV4", name: "n", ok: false, checked: 10, violations: 1, sample: [{ candidateId: "C0000001", name: "secret" }] },
      { id: "INV4", name: "m", ok: true, checked: 5, violations: 0, sample: [] },
    ]);
    expect(JSON.stringify(s)).not.toContain("secret");
    expect(JSON.stringify(s)).not.toContain("sample");
    expect(s).toMatchObject({ reachable: true, passed: 1, failed: 1 });
  });
  it("marks a service that answered nonsense as unreachable and totals everything", () => {
    const down = summarise("payments", { nope: true });
    const up = summarise("scoring", [{ id: "INV1", name: "a", ok: true, checked: 3, violations: 0, sample: [] }]);
    expect(down.reachable).toBe(false);
    expect(totalsOf([down, up])).toEqual({ services: 2, reachable: 1, checks: 1, passed: 1, failed: 0 });
  });
});

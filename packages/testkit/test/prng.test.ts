import { describe, expect, it } from "vitest";
import { makeAnswers, makeApplicant, makeCentres, makeKey, mulberry32, seedFrom, shuffle, uuidFrom } from "../src/index.js";

const take = (seed: number, n: number) => {
  const rng = mulberry32(seed);
  return Array.from({ length: n }, () => rng());
};

describe("mulberry32", () => {
  it("gives the same sequence for the same seed", () => {
    expect(take(42, 1000)).toEqual(take(42, 1000));
  });

  it("gives a different sequence for a different seed", () => {
    expect(take(42, 10)).not.toEqual(take(43, 10));
  });

  it("matches the published reference value for seed 1", () => {
    expect(mulberry32(1)()).toBe(0.6270739405881613);
  });

  it("stays in [0, 1)", () => {
    for (const x of take(7, 10000)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe("seeded helpers", () => {
  it("seedFrom depends on the parts, not on call order", () => {
    expect(seedFrom(42, "C0000001", "S1")).toBe(seedFrom(42, "C0000001", "S1"));
    expect(seedFrom(42, "C0000001", "S1")).not.toBe(seedFrom(42, "C0000001", "S2"));
  });

  it("shuffle is a permutation and repeatable", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const a = shuffle(mulberry32(5), items);
    expect([...a].sort((x, y) => x - y)).toEqual(items);
    expect(shuffle(mulberry32(5), items)).toEqual(a);
  });

  it("uuidFrom makes version 4 UUIDs that repeat per seed", () => {
    const id = uuidFrom(mulberry32(9));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidFrom(mulberry32(9))).toBe(id);
  });
});

describe("generators", () => {
  it("makeApplicant is deterministic and uses the test phone range", () => {
    const a = Array.from({ length: 200 }, (_, i) => makeApplicant(mulberry32(seedFrom(42, i)), i));
    const b = Array.from({ length: 200 }, (_, i) => makeApplicant(mulberry32(seedFrom(42, i)), i));
    expect(a).toEqual(b);
    for (const x of a) {
      expect(x.phone).toMatch(/^90000\d{5}$/);
      expect(new Set(x.districtPrefs).size).toBe(3);
      expect(x.dob).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("makeCentres gives each shift the same capacity, adding up to the seats", () => {
    const centres = makeCentres(mulberry32(1), { count: 20, seatsMin: 200, seatsMax: 1200 });
    expect(centres).toHaveLength(20);
    for (const c of centres) {
      const s1 = c.shifts.S1;
      const seats = s1.general + s1.ground + s1.scribe;
      expect(seats).toBeGreaterThanOrEqual(200);
      expect(seats).toBeLessThanOrEqual(1200);
      expect(c.shifts.S2).toEqual(s1);
      expect(c.shifts.S3).toEqual(s1);
    }
    expect(makeCentres(mulberry32(1), { count: 20 })).toEqual(makeCentres(mulberry32(1), { count: 20 }));
  });

  it("makeKey and makeAnswers repeat per seed and have 150 questions", () => {
    const key = makeKey(42, "S2");
    expect(key.items).toHaveLength(150);
    expect(makeKey(42, "S2")).toEqual(key);
    expect(makeKey(42, "S1")).not.toEqual(key);
    const answers = makeAnswers(42, "C0000007", "S2");
    expect(answers).toMatch(/^[ABCD-]{150}$/);
    expect(makeAnswers(42, "C0000007", "S2")).toBe(answers);
    expect(makeAnswers(42, "C0000008", "S2")).not.toBe(answers);
  });
});

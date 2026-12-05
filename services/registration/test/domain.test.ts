import { describe, expect, it } from "vitest";
import { makeSyntheticApplicant, seededRandom } from "../src/domain/applicants.js";
import { detectImage } from "../src/domain/image.js";
import { hashPassword, verifyPassword } from "../src/domain/password.js";
import { canonicalJson, requestHash } from "../src/domain/request-hash.js";

describe("request hash", () => {
  it("does not depend on key order", () => {
    expect(requestHash({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(requestHash({ b: { d: "x", c: [1, 2] }, a: 1 }));
  });
  it.each([
    [{ a: 1 }, { a: 2 }],
    [{ a: [1, 2] }, { a: [2, 1] }],
    [{ a: "1" }, { a: 1 }],
    [{ a: 1 }, { a: 1, b: 1 }],
  ])("tells %j from %j", (x, y) => {
    expect(requestHash(x)).not.toBe(requestHash(y));
  });
  it("writes sorted compact JSON", () => {
    expect(canonicalJson({ b: 1, a: [true, null] })).toBe('{"a":[true,null],"b":1}');
  });
});

describe("image detection by magic bytes", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]);
  it.each([
    ["png", png, "png"],
    ["jpeg", jpeg, "jpg"],
  ])("accepts %s", (_n, bytes, ext) => {
    expect(detectImage(bytes)?.ext).toBe(ext);
  });
  it.each([
    ["text", Buffer.from("hello world")],
    ["gif", Buffer.from("GIF89a....")],
    ["empty", Buffer.alloc(0)],
    ["a png header cut short", png.subarray(0, 5)],
  ])("refuses %s", (_n, bytes) => {
    expect(detectImage(bytes)).toBeUndefined();
  });
});

describe("password hashing", () => {
  it("verifies the right password and refuses a wrong one", async () => {
    const stored = await hashPassword("dev-only-secret");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("dev-only-secret", stored)).toBe(true);
    expect(await verifyPassword("dev-only-secreT", stored)).toBe(false);
  });
  it("uses a new salt every time", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });
  it("refuses a malformed stored value", async () => {
    expect(await verifyPassword("x", "plain")).toBe(false);
  });
});

describe("synthetic applicants", () => {
  const options = { groundPercent: 5, scribePercent: 1, districts: ["D1", "D2", "D3", "D4"], posts: ["P1", "P2", "P3"] };
  it("are the same for the same seed and differ for another", () => {
    const run = (seed: number) => {
      const rng = seededRandom(seed);
      return Array.from({ length: 20 }, (_, i) => makeSyntheticApplicant(rng, i, options));
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
  });
  it("keep phones in the test range, three preferences and valid dates", () => {
    const rng = seededRandom(3);
    for (let i = 0; i < 200; i += 1) {
      const a = makeSyntheticApplicant(rng, i, options);
      expect(a.phone).toMatch(/^90000\d{5}$/);
      expect(a.districtPrefs).toHaveLength(3);
      expect(a.dob).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(a.postPrefs.length).toBeGreaterThanOrEqual(1);
    }
  });
  it("follow the requested share of needs", () => {
    const rng = seededRandom(11);
    const all = Array.from({ length: 4000 }, (_, i) => makeSyntheticApplicant(rng, i, { ...options, groundPercent: 10, scribePercent: 0 }));
    const ground = all.filter((a) => a.needGround).length;
    expect(ground).toBeGreaterThan(300);
    expect(ground).toBeLessThan(500);
    expect(all.some((a) => a.needScribe)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  DEFAULT_MARKING, assignmentHash, expectedNormalised, expectedParams, expectedRaw, formatScaled, isqrt,
  mulberry32, paramsOf, parseScaled, roundDiv, scoreSheet, withinOneMicro,
} from "../src/index.js";
import type { KeyItem } from "../src/index.js";

const allA = (): KeyItem[] => Array.from({ length: 150 }, (_, i) => ({ questionNo: i + 1, accepted: ["A"] }));

describe("roundDiv (half away from zero)", () => {
  it.each([
    [5n, 2n, 3n], [-5n, 2n, -3n], [5n, -2n, -3n], [-5n, -2n, 3n],
    [7n, 2n, 4n], [4n, 3n, 1n], [5n, 3n, 2n], [-4n, 3n, -1n], [0n, 9n, 0n], [1n, 3n, 0n],
  ])("roundDiv(%s, %s) = %s", (a, b, q) => {
    expect(roundDiv(a, b)).toBe(q);
  });
});

describe("isqrt", () => {
  it("handles small values", () => {
    expect([0n, 1n, 2n, 3n, 4n, 8n, 9n, 10n].map(isqrt)).toEqual([0n, 1n, 1n, 1n, 2n, 2n, 3n, 3n]);
  });

  it("is exact on perfect squares up to 10^30", () => {
    const rng = mulberry32(30);
    const roots = [10n ** 15n, 999_999_999_999_999n, 31_622_776_601_683n, 1n << 49n];
    for (let i = 0; i < 200; i++) roots.push(BigInt(Math.floor(rng() * 1e9)) * BigInt(Math.floor(rng() * 1e6) + 1));
    for (const r of roots) expect(isqrt(r * r)).toBe(r);
    expect(isqrt(10n ** 30n)).toBe(10n ** 15n);
  });

  it("floors non-perfect squares up to 10^30", () => {
    expect(isqrt(10n ** 30n - 1n)).toBe(10n ** 15n - 1n);
    expect(isqrt(2n * 10n ** 28n)).toBe(141_421_356_237_309n);
    const rng = mulberry32(31);
    for (let i = 0; i < 200; i++) {
      const n = BigInt(Math.floor(rng() * 1e15)) * BigInt(Math.floor(rng() * 1e15)) + 1n;
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });

  it("refuses negative input", () => {
    expect(() => isqrt(-1n)).toThrow(RangeError);
  });
});

describe("decimal strings", () => {
  it("parses and formats at a fixed scale", () => {
    expect(parseScaled("-0.25", 2)).toBe(-25n);
    expect(parseScaled("1", 2)).toBe(100n);
    expect(parseScaled("12.5", 6)).toBe(12_500_000n);
    expect(formatScaled(-3n, 2)).toBe("-0.03");
    expect(formatScaled(7_071_068n, 6)).toBe("7.071068");
    expect(() => parseScaled("0.125", 2)).toThrow(RangeError);
  });
});

// Hand-computed cases. Each comment shows the arithmetic done on paper.
describe("oracle, hand-computed cases", () => {
  it("case 1: raw marks with two accepted answers, dropped questions, wrong and blank", () => {
    // Key all A; Q5 accepts A or B; Q101 accepts B or C; Q102 and Q150 dropped.
    // Answers: Q1-100 A, Q101-120 B, Q121-150 blank.
    // correct 101 (Q1-100, Q101), dropped 2 (Q102 answered B, Q150 blank), wrong 18 (Q103-120), blank 29.
    // raw = 101 + 2 - 18 * 0.25 = 98.50 = 9850 hundredths.
    const key = allA();
    key[4] = { questionNo: 5, accepted: ["A", "B"] };
    key[100] = { questionNo: 101, accepted: ["B", "C"] };
    key[101] = { questionNo: 102, accepted: ["A"], dropped: true };
    key[149] = { questionNo: 150, accepted: ["A"], dropped: true };
    const answers = "A".repeat(100) + "B".repeat(20) + "-".repeat(30);
    expect(scoreSheet(answers, key, DEFAULT_MARKING)).toEqual({ rawHundredths: 9850n, correct: 101, wrong: 18, blank: 29, dropped: 2 });
  });

  it("case 2: a negative raw mark (all 150 wrong)", () => {
    // 150 * -0.25 = -37.50 = -3750 hundredths.
    expect(expectedRaw("B".repeat(150), allA(), DEFAULT_MARKING)).toBe(-3750n);
  });

  it("case 3: parameters with a shift deviation of 0 and a non-perfect overall square", () => {
    // S1 = [50.00, 50.00]: mean 50, n*S2 - S1^2 = 2*50e6 - 1e8 = 0, so sd 0.
    // S2 = [40.00, 60.00]: mean 50, n*S2 - S1^2 = 2*52e6 - 1e8 = 4e6; isqrt(4e18) = 2e9; 2e9 / 200 = 1e7 (10.000000).
    // overall: n 4, S1 2e4, S2 102e6: 4*102e6 - 4e8 = 8e6; isqrt(8e18) = 2828427124; / 400 = 7071067.81 -> 7071068.
    const p = expectedParams({ S1: [5000n, 5000n], S2: [4000n, 6000n] });
    expect(p.shifts.S1).toEqual({ meanMicro: 50_000_000n, sdMicro: 0n, n: 2 });
    expect(p.shifts.S2).toEqual({ meanMicro: 50_000_000n, sdMicro: 10_000_000n, n: 2 });
    expect(p.overall).toEqual({ meanMicro: 50_000_000n, sdMicro: 7_071_068n, n: 4 });
    expect(withinOneMicro(7_071_068n, "7.071067")).toBe(true);
    expect(withinOneMicro(7_071_068n, "7.071070")).toBe(false);
  });

  it("case 4: normalised with shift deviation 0 is the overall mean rounded, else one division", () => {
    // sd_shift 0: round(50.000000, 2) = 50.00; round(50.125000, 2) = 50.13 (half away from zero).
    const overall = { meanMicro: 50_000_000n, sdMicro: 7_071_068n };
    expect(expectedNormalised(5000n, { meanMicro: 50_000_000n, sdMicro: 0n }, overall)).toBe(5000n);
    expect(expectedNormalised(1234n, { meanMicro: 12_340_000n, sdMicro: 0n }, { meanMicro: 50_125_000n, sdMicro: 1n })).toBe(5013n);
    // S2 raw 60.00: (5e7*1e7 + (6e7 - 5e7)*7071068) / (1e7*1e4) = 570710680000000 / 1e11 = 5707.1068 -> 5707 (57.07).
    expect(expectedNormalised(6000n, { meanMicro: 50_000_000n, sdMicro: 10_000_000n }, overall)).toBe(5707n);
  });

  it("case 5: a tie at exactly half a hundredth rounds away from zero", () => {
    // M 50, SD 10, m 40, s 8, raw 40.02: 50 + 0.02 * 10 / 8 = 50.025 exactly.
    // (5e7*8e6 + (40020000 - 4e7)*1e7) / (8e6*1e4) = 400200000000000 / 8e10 = 5002.5 -> 5003.
    expect(expectedNormalised(4002n, { meanMicro: 40_000_000n, sdMicro: 8_000_000n }, { meanMicro: 50_000_000n, sdMicro: 10_000_000n })).toBe(5003n);
  });

  it("case 6: a negative normalised mark with a tie", () => {
    // M 10, SD 10, m 40, s 8, raw 31.98: 10 + (-8.02) * 1.25 = -0.025 exactly.
    // (1e7*8e6 + (31980000 - 4e7)*1e7) / 8e10 = (8e13 - 8.02e13) / 8e10 = -2.5 -> -3 (-0.03).
    expect(expectedNormalised(3198n, { meanMicro: 40_000_000n, sdMicro: 8_000_000n }, { meanMicro: 10_000_000n, sdMicro: 10_000_000n })).toBe(-3n);
    // and a plain negative: raw 20.00 gives 10 - 25 = -15.00.
    expect(expectedNormalised(2000n, { meanMicro: 40_000_000n, sdMicro: 8_000_000n }, { meanMicro: 10_000_000n, sdMicro: 10_000_000n })).toBe(-1500n);
  });

  it("case 7: a mean that ties at the 6th place, positive and negative", () => {
    // 31 zeros and one 0.01: mean = 1e4 / 32 = 312.5 micro -> 313; sd: 32*1 - 1 = 31, isqrt(31e12) = 5567764, / 3200 = 1739.93 -> 1740.
    const xs = [...Array.from({ length: 31 }, () => 0n), 1n];
    expect(paramsOf(xs)).toEqual({ meanMicro: 313n, sdMicro: 1740n, n: 32 });
    expect(paramsOf(xs.map((x) => -x)).meanMicro).toBe(-313n);
  });

  it("refuses an empty population and a key that does not match the sheet", () => {
    expect(() => paramsOf([])).toThrow(RangeError);
    expect(() => expectedRaw("A".repeat(149), allA(), DEFAULT_MARKING)).toThrow(RangeError);
  });
});

describe("assignmentHash", () => {
  it("is order independent, skips inactive rows and matches a hand hash", () => {
    const rows = [
      { candidateId: "C0000002", centreId: "c1", shiftId: "S1", seatNo: 2 },
      { candidateId: "C0000001", centreId: "c1", shiftId: "S1", seatNo: 1 },
    ];
    const h = assignmentHash(rows);
    expect(assignmentHash([...rows].reverse())).toBe(h);
    expect(assignmentHash([...rows, { candidateId: "C0000003", centreId: "c1", shiftId: "S1", seatNo: 3, status: "superseded" }])).toBe(h);
    // printf 'C0000001,c1,S1,1\nC0000002,c1,S1,2\n' | sha256sum
    expect(h).toBe("7be372a9c5c40cf71988b1b68bb5b8b2d4346c4908ee20c37ce677bdf8bfb528");
  });
});

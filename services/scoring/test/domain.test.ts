import { describe, expect, it } from "vitest";
import { expectedRaw, makeAnswers, makeKey, mulberry32, randInt, seedFrom } from "@ph/testkit";
import { formatHundredths, parseHundredths } from "../src/domain/decimal.js";
import { RuleError } from "../src/domain/errors.js";
import { applyChanges, diffKeys, provisionalItems, sameKey } from "../src/domain/keys.js";
import { rankEntries } from "../src/domain/rank.js";
import { score, type KeyItem, type Marking } from "../src/domain/score.js";
import { sheetSetHash } from "../src/domain/sheet-set.js";

const MARKING: Marking = { correct: "1", wrong: "-0.25", blank: "0" };

/** 150 items, all accepting "A", with overrides for the first questions. */
function key(overrides: Partial<KeyItem>[] = []): KeyItem[] {
  return Array.from({ length: 150 }, (_, i) => ({ questionNo: i + 1, accepted: ["A"], dropped: false, ...(overrides[i] ?? {}) }));
}

/** Answers: the given prefix, then "-" for the rest. */
const answers = (prefix: string): string => prefix.padEnd(150, "-");

describe("decimal", () => {
  it.each([
    ["1", 100], ["-0.25", -25], ["0", 0], ["72.5", 7250], ["-0", 0], ["150.00", 15000], ["0.05", 5],
  ])("parses %s", (text, value) => expect(parseHundredths(text)).toBe(value));

  it.each([["1.234"], ["abc"], [""], ["1e3"]])("refuses %s", (text) => expect(() => parseHundredths(text)).toThrow(RuleError));

  it.each([[0, "0.00"], [-3, "-0.03"], [7250, "72.50"], [-3750, "-37.50"], [5, "0.05"]])("formats %s", (v, text) =>
    expect(formatHundredths(v)).toBe(text));
});

describe("score", () => {
  it.each([
    { name: "all blank", key: key(), answers: answers(""), raw: 0, correct: 0, wrong: 0, blank: 150, dropped: 0 },
    { name: "one correct", key: key(), answers: answers("A"), raw: 100, correct: 1, wrong: 0, blank: 149, dropped: 0 },
    { name: "one wrong", key: key(), answers: answers("B"), raw: -25, correct: 0, wrong: 1, blank: 149, dropped: 0 },
    { name: "correct, wrong, blank", key: key(), answers: answers("AB-A"), raw: 175, correct: 2, wrong: 1, blank: 147, dropped: 0 },
    { name: "multi-answer: either option counts", key: key([{ accepted: ["A", "C"] }, { accepted: ["A", "C"] }]), answers: answers("CA"), raw: 200, correct: 2, wrong: 0, blank: 148, dropped: 0 },
    { name: "multi-answer: other option is wrong", key: key([{ accepted: ["A", "C"] }]), answers: answers("D"), raw: -25, correct: 0, wrong: 1, blank: 149, dropped: 0 },
    { name: "dropped with a blank gives the mark", key: key([{ dropped: true }]), answers: answers("-"), raw: 100, correct: 0, wrong: 0, blank: 149, dropped: 1 },
    { name: "dropped with a wrong mark gives the mark", key: key([{ dropped: true }]), answers: answers("D"), raw: 100, correct: 0, wrong: 0, blank: 149, dropped: 1 },
    { name: "dropped with the right mark counts once", key: key([{ dropped: true }]), answers: answers("A"), raw: 100, correct: 0, wrong: 0, blank: 149, dropped: 1 },
    { name: "all wrong", key: key(), answers: "B".repeat(150), raw: -3750, correct: 0, wrong: 150, blank: 0, dropped: 0 },
    { name: "all correct", key: key(), answers: "A".repeat(150), raw: 15000, correct: 150, wrong: 0, blank: 0, dropped: 0 },
  ])("$name", (c) => {
    const s = score(c.answers, c.key, MARKING);
    expect(s).toEqual({ rawHundredths: c.raw, correct: c.correct, wrong: c.wrong, blank: c.blank, dropped: c.dropped });
  });

  it("uses the marking scheme stored on the key version", () => {
    const s = score(answers("ABA"), key(), { correct: "4", wrong: "-1", blank: "0.5" });
    expect(s.rawHundredths).toBe(400 - 100 + 400 + 147 * 50);
  });

  it("refuses an incomplete key and bad answers", () => {
    expect(() => score(answers(""), key().slice(1), MARKING)).toThrow(RuleError);
    expect(() => score("A", key(), MARKING)).toThrow(RuleError);
  });

  it("agrees with the testkit oracle on 2,000 random sheets and keys", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 2_000; i++) {
      const seed = randInt(rng, 1, 1_000_000);
      const base = makeKey(seed, "S1").items.map((it) => ({ ...it, dropped: false }));
      const items = base.map((it) => (rng() < 0.03 ? { ...it, dropped: true } : rng() < 0.05 ? { ...it, accepted: ["A", "B"] } : it));
      const sheet = makeAnswers(seed, `C${String(i).padStart(7, "0")}`, "S1");
      const marking = rng() < 0.5 ? MARKING : { correct: "2", wrong: "-0.5", blank: "0.25" };
      expect(BigInt(score(sheet, items, marking).rawHundredths), `seed ${seed}`).toBe(expectedRaw(sheet, items, marking));
    }
  });
});

describe("keys", () => {
  const items = Array.from({ length: 150 }, (_, i) => ({ questionNo: i + 1, accepted: ["B"] }));

  it("builds a provisional key in question order and sorts options", () => {
    const k = provisionalItems([...items].reverse().map((i, n) => (n === 0 ? { ...i, accepted: ["D", "A", "D"] } : i)));
    expect(k[0]).toEqual({ questionNo: 1, accepted: ["B"], dropped: false });
    expect(k[149]).toEqual({ questionNo: 150, accepted: ["A", "D"], dropped: false });
  });

  it.each([
    ["a missing question", items.slice(1)],
    ["a repeated question", [...items, { questionNo: 3, accepted: ["A"] }]],
    ["an option outside A to D", items.map((i, n) => (n === 0 ? { ...i, accepted: ["E"] } : i))],
  ])("refuses a provisional key with %s", (_name, bad) => expect(() => provisionalItems(bad)).toThrow(RuleError));

  it("applies 3 changes and 1 drop and reports exactly those 4 questions", () => {
    const before = provisionalItems(items);
    const after = applyChanges(before, [
      { questionNo: 10, accepted: ["C"] },
      { questionNo: 20, accepted: ["A", "B"] },
      { questionNo: 30, accepted: ["D"] },
      { questionNo: 40, dropped: true },
    ]);
    const changes = diffKeys(before, after);
    expect(changes.map((c) => c.questionNo)).toEqual([10, 20, 30, 40]);
    expect(changes[3]).toEqual({ questionNo: 40, before: { accepted: ["B"], dropped: false }, after: { accepted: ["B"], dropped: true } });
    expect(before[9]?.accepted).toEqual(["B"]);
  });

  it("a change that changes nothing is not reported; the same question twice is refused", () => {
    const before = provisionalItems(items);
    expect(diffKeys(before, applyChanges(before, [{ questionNo: 5, accepted: ["B"] }]))).toEqual([]);
    expect(() => applyChanges(before, [{ questionNo: 5, accepted: ["A"] }, { questionNo: 5, dropped: true }])).toThrow(RuleError);
    expect(() => applyChanges(before, [{ questionNo: 5, accepted: [] }])).toThrow(RuleError);
  });

  it("sameKey compares items and marking", () => {
    const k = provisionalItems(items);
    expect(sameKey({ items: k, marking: MARKING }, { items: provisionalItems(items), marking: { ...MARKING } })).toBe(true);
    expect(sameKey({ items: k, marking: MARKING }, { items: k, marking: { ...MARKING, wrong: "-0.5" } })).toBe(false);
  });
});

describe("rank", () => {
  it.each([
    {
      name: "normalised descending first",
      entries: [{ candidateId: "C0000001", n: 5000, wrong: 0, dob: "2000-01-01" }, { candidateId: "C0000002", n: 6000, wrong: 9, dob: "2000-01-01" }],
      order: ["C0000002", "C0000001"],
    },
    {
      name: "tie on normalised: fewer wrong answers first",
      entries: [{ candidateId: "C0000001", n: 5000, wrong: 4, dob: "1990-01-01" }, { candidateId: "C0000002", n: 5000, wrong: 3, dob: "2000-01-01" }],
      order: ["C0000002", "C0000001"],
    },
    {
      name: "tie on wrong: older first",
      entries: [{ candidateId: "C0000001", n: 5000, wrong: 3, dob: "1999-12-31" }, { candidateId: "C0000002", n: 5000, wrong: 3, dob: "1999-02-01" }],
      order: ["C0000002", "C0000001"],
    },
    {
      name: "full tie: candidateId ascending",
      entries: [{ candidateId: "C0000009", n: 5000, wrong: 3, dob: "1999-02-01" }, { candidateId: "C0000003", n: 5000, wrong: 3, dob: "1999-02-01" }],
      order: ["C0000003", "C0000009"],
    },
    {
      name: "negative marks rank below zero",
      entries: [{ candidateId: "C0000001", n: -125, wrong: 5, dob: "1999-02-01" }, { candidateId: "C0000002", n: 0, wrong: 0, dob: "1999-02-01" }],
      order: ["C0000002", "C0000001"],
    },
  ])("$name", (c) => {
    const ranks = rankEntries(c.entries.map((e) => ({ candidateId: e.candidateId, normalisedHundredths: e.n, wrong: e.wrong, dob: e.dob })));
    expect(c.order.map((id) => ranks.get(id))).toEqual([1, 2]);
  });

  it("gives every candidate a distinct rank whatever the input order", () => {
    const rng = mulberry32(seedFrom(7, "rank"));
    const entries = Array.from({ length: 500 }, (_, i) => ({
      candidateId: `C${String(i).padStart(7, "0")}`, normalisedHundredths: randInt(rng, 0, 20) * 100, wrong: randInt(rng, 0, 3),
      dob: `199${randInt(rng, 0, 1)}-01-0${randInt(rng, 1, 2)}`,
    }));
    const a = rankEntries(entries);
    const b = rankEntries([...entries].reverse());
    expect(new Set(a.values()).size).toBe(500);
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
  });
});

describe("sheet set hash", () => {
  it("is the sha256 of the sorted ids joined by newlines, whatever the input order", () => {
    // sha256 of "a" newline "b", computed independently.
    expect(sheetSetHash(["b", "a"])).toBe("7e18f737311b2dc3b2f269dd78396b0351f14fb66efa879f768cb23181883c78");
    expect(sheetSetHash(["b", "a"])).toBe(sheetSetHash(["a", "b"]));
    expect(sheetSetHash([])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

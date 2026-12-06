import { describe, expect, it } from "vitest";
import type { SnapshotEntry } from "@ph/contracts";
import { explain, explainNewEntrant, isChanged, normalisationNote, questionChanges, type EntryMarks, type KeyVersionData } from "../src/domain/explain.js";
import { applyChanges } from "../src/domain/keys.js";
import { buildSnapshot } from "../src/domain/snapshot.js";
import type { KeyItem } from "../src/domain/score.js";

const MARKING = { correct: "1", wrong: "-0.25", blank: "0" };
const base: KeyItem[] = Array.from({ length: 150 }, (_, i) => ({ questionNo: i + 1, accepted: ["A"], dropped: false }));
const v1: KeyVersionData = { version: 1, items: base, marking: MARKING };
const v2: KeyVersionData = {
  version: 2,
  marking: MARKING,
  items: applyChanges(base, [
    { questionNo: 1, accepted: ["B"] },
    { questionNo: 2, accepted: ["A", "C"] },
    { questionNo: 3, accepted: ["D"] },
    { questionNo: 4, dropped: true },
  ]),
};

describe("questionChanges", () => {
  it("lists all 4 changed questions with the candidate's answer and the mark difference", () => {
    // q1 answered A (right before, wrong after), q2 answered C (wrong before, right after), q3 blank, q4 answered B (wrong, then dropped)
    const answers = "AC-B".padEnd(150, "A");
    expect(questionChanges(answers, v1, v2)).toEqual([
      { questionNo: 1, yourAnswer: "A", before: "1.00", after: "-0.25", delta: "-1.25" },
      { questionNo: 2, yourAnswer: "C", before: "-0.25", after: "1.00", delta: "1.25" },
      { questionNo: 3, yourAnswer: "-", before: "0.00", after: "0.00", delta: "0.00" },
      { questionNo: 4, yourAnswer: "B", before: "-0.25", after: "1.00", delta: "1.25" },
    ]);
  });

  it("lists every question when the marking scheme changed the marks", () => {
    const harsher: KeyVersionData = { version: 2, items: base, marking: { correct: "1", wrong: "-1", blank: "0" } };
    const out = questionChanges("B".repeat(150), v1, harsher);
    expect(out).toHaveLength(150);
    expect(out[0]).toEqual({ questionNo: 1, yourAnswer: "B", before: "-0.25", after: "-1.00", delta: "-0.75" });
  });
});

describe("explanation and change flag", () => {
  const before: EntryMarks = { sheetId: "s1", keyVersion: 1, normalisationVersion: null, rawHundredths: 5000, normalisedHundredths: null, rank: null };
  const after: EntryMarks = { sheetId: "s1", keyVersion: 2, normalisationVersion: 1, rawHundredths: 5250, normalisedHundredths: 5312, rank: 7 };

  it("flags a change in key version, marks or rank, and nothing else", () => {
    expect(isChanged(before, before)).toBe(false);
    expect(isChanged(before, after)).toBe(true);
    expect(isChanged(after, { ...after, rank: 8 })).toBe(true);
  });

  it("explains the raw and normalised marks before and after with the parameters", () => {
    const e = explain({
      previousRevision: 1, answers: "AC-B".padEnd(150, "A"), before, after, keyBefore: v1, keyAfter: v2, normBefore: null,
      normAfter: { version: 1, shiftId: "S1", shift: { mean: "61.234500", sd: "12.500000" }, overall: { mean: "60.000000", sd: "11.000000" } },
    });
    expect(e.rawBefore).toBe("50.00");
    expect(e.rawAfter).toBe("52.50");
    expect(e.normalisedBefore).toBeNull();
    expect(e.normalisedAfter).toBe("53.12");
    expect(e.questions.map((q) => q.questionNo)).toEqual([1, 2, 3, 4]);
    expect(e.normalisationNote).toBe(
      "Normalised marks are new in this revision (normalisation version 1): shift S1 mean 61.234500, sd 12.500000; overall mean 60.000000, sd 11.000000.",
    );
  });

  it("notes a normalisation version change and is silent when it did not change", () => {
    const n1 = { version: 1, shiftId: "S2", shift: { mean: "1.000000", sd: "2.000000" }, overall: { mean: "3.000000", sd: "4.000000" } };
    const n2 = { ...n1, version: 2, shift: { mean: "1.500000", sd: "2.000000" } };
    expect(normalisationNote(n1, n1)).toBeNull();
    expect(normalisationNote(null, null)).toBeNull();
    expect(normalisationNote(n1, n2)).toContain("Normalisation version 1 to 2");
  });
});

describe("new entrant", () => {
  const after: EntryMarks = { sheetId: "s9", keyVersion: 2, normalisationVersion: 1, rawHundredths: 4100, normalisedHundredths: 4388, rank: 3 };
  const norm = { version: 1, shiftId: "S2", shift: { mean: "40.000000", sd: "5.000000" }, overall: { mean: "42.000000", sd: "6.000000" } };

  it("explains a first published mark with null before values and says why", () => {
    const e = explainNewEntrant({ previousRevision: 4, after, normAfter: norm });
    expect(e).toMatchObject({ previousRevision: 4, rawBefore: null, rawAfter: "41.00", normalisedBefore: null, normalisedAfter: "43.88", questions: [] });
    expect(e.normalisationNote).toContain("First published mark: this candidate was not in revision 4.");
    expect(e.normalisationNote).toContain("shift S2 mean 40.000000");
  });

  it("is a valid snapshot line (the contract allows a null rawBefore)", () => {
    const entry: SnapshotEntry = {
      candidateId: "C0000009", shiftId: "S2", sheetId: "s9", imageSha256: "b".repeat(64), keyVersion: 2, normalisationVersion: 1,
      raw: "41.00", normalised: "43.88", correct: 50, wrong: 5, blank: 95, dropped: 0, rank: 3, selectedPost: null, departmentId: null,
      changed: true, explanation: explainNewEntrant({ previousRevision: 4, after, normAfter: norm }),
    };
    expect(() => buildSnapshot([entry])).not.toThrow();
  });
});

describe("snapshot", () => {
  const entry = (candidateId: string): SnapshotEntry => ({
    candidateId, shiftId: "S1", sheetId: `sheet-${candidateId}`, imageSha256: "a".repeat(64), keyVersion: 2, normalisationVersion: 1,
    raw: "52.50", normalised: "53.12", correct: 60, wrong: 10, blank: 79, dropped: 1, rank: 1, selectedPost: null, departmentId: null,
    changed: true, explanation: null,
  });

  it("is sorted by candidateId and gives the same bytes and sha256 for any input order", () => {
    const a = buildSnapshot([entry("C0000003"), entry("C0000001"), entry("C0000002")]);
    const b = buildSnapshot([entry("C0000002"), entry("C0000003"), entry("C0000001")]);
    expect(a.sha256).toBe(b.sha256);
    expect(a.body.equals(b.body)).toBe(true);
    const lines = a.body.toString("utf8").trimEnd().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as SnapshotEntry).candidateId)).toEqual(["C0000001", "C0000002", "C0000003"]);
    expect(a.count).toBe(3);
  });

  it("refuses an entry that breaks the contract", () => {
    expect(() => buildSnapshot([{ ...entry("C0000001"), raw: "52.5" }])).toThrow();
  });
});

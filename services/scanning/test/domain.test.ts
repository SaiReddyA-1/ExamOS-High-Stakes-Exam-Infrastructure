import { describe, expect, it } from "vitest";
import { encodeSheet, readSheet } from "@ph/contracts";
import { duplicateRefs, manifestHash, sheetSetHash, sortedManifest } from "../src/domain/manifest.js";
import { decideIngest, statusAfterRead } from "../src/domain/release.js";

const sha = (c: string): string => c.repeat(64);
const entries = [
  { sheetRef: "b", sha256: sha("b"), size: 20 },
  { sheetRef: "a", sha256: sha("a"), size: 10 },
];

describe("manifest", () => {
  it("hashes the same manifest the same way in any order", () => {
    expect(manifestHash("S1", entries)).toBe(manifestHash("S1", [...entries].reverse()));
  });

  it.each([
    ["another shift", "S2", entries],
    ["a different size", "S1", [{ ...entries[0]!, size: 21 }, entries[1]!]],
    ["a different hash", "S1", [{ ...entries[0]!, sha256: sha("c") }, entries[1]!]],
    ["a different ref", "S1", [{ ...entries[0]!, sheetRef: "z" }, entries[1]!]],
    ["a missing entry", "S1", [entries[0]!]],
  ])("gives another hash for %s", (_name, shift, list) => {
    expect(manifestHash(shift, list)).not.toBe(manifestHash("S1", entries));
  });

  it("sorts by sheetRef and finds repeated refs", () => {
    expect(sortedManifest(entries).map((e) => e.sheetRef)).toEqual(["a", "b"]);
    expect(duplicateRefs([...entries, entries[0]!])).toEqual(["b"]);
    expect(duplicateRefs(entries)).toEqual([]);
  });

  it("hashes the sorted sheet ids joined by newlines", () => {
    expect(sheetSetHash(["b", "a"])).toBe(sheetSetHash(["a", "b"]));
    expect(sheetSetHash(["a", "b"])).not.toBe(sheetSetHash(["a"]));
  });
});

const marks = "ABCD".repeat(37) + "A-";
const good = readSheet(encodeSheet({ candidateId: "C0000001", shiftId: "S1", marks, lowConfidence: [] }));
const unreadable = readSheet(encodeSheet({ candidateId: "C0000001", shiftId: "S1", marks: `?${marks.slice(1)}`, lowConfidence: [1] }));
const corrupt = readSheet(Buffer.from("not a sheet at all"));

describe("release rule", () => {
  it.each([
    ["present", "released"],
    ["absent", "flagged_absent"],
    [null, "awaiting_attendance"],
  ] as const)("attendance %s gives %s", (attendance, expected) => {
    expect(statusAfterRead(attendance)).toBe(expected);
  });

  it("decides what happens to each reader outcome", () => {
    expect(decideIngest(corrupt, null, false).kind).toBe("quarantine");
    expect(decideIngest(unreadable, "present", false)).toMatchObject({ kind: "review", reason: "unreadable", candidateId: "C0000001" });
    expect(decideIngest(good, "present", false)).toMatchObject({ kind: "accept", next: "released" });
    expect(decideIngest(good, null, false)).toMatchObject({ kind: "accept", next: "awaiting_attendance" });
  });

  it("sends a second sheet of the same candidate to review as a conflict", () => {
    expect(decideIngest(good, "present", true)).toMatchObject({ kind: "review", reason: "conflict" });
  });
});

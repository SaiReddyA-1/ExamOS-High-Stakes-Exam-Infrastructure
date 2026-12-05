import { describe, expect, it } from "vitest";
import { encodeSheet, readSheet } from "../src/index.js";

const good = "ABCD".repeat(37) + "A-";

describe("sheet codec", () => {
  it("round-trips a readable sheet", () => {
    const buf = encodeSheet({ candidateId: "C0000123", shiftId: "S2", marks: good, lowConfidence: [] });
    expect(readSheet(buf)).toEqual({ kind: "read", candidateId: "C0000123", shiftId: "S2", answers: good });
  });

  it("reports a low confidence list as unreadable and keeps the partial marks", () => {
    const buf = encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks: good, lowConfidence: [5, 99] });
    expect(readSheet(buf)).toEqual({
      kind: "unreadable", candidateId: "C0000123", shiftId: "S1", partial: good, lowConfidence: [5, 99],
    });
  });

  it("reports a mark outside A to D and dash as unreadable", () => {
    const marks = "?" + good.slice(1);
    const r = readSheet(encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks, lowConfidence: [] }));
    expect(r.kind).toBe("unreadable");
  });

  it("reports an unreadable candidate id as null", () => {
    const r = readSheet(encodeSheet({ candidateId: null, shiftId: "S3", marks: good, lowConfidence: [] }));
    expect(r).toMatchObject({ kind: "unreadable", candidateId: null, shiftId: "S3" });
  });

  it("is corrupt on a bad header, a flipped byte, a checksum mismatch and a short file", () => {
    const buf = encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks: good, lowConfidence: [] });
    const badHeader = Buffer.from(buf);
    badHeader[0] = 0x58;
    expect(readSheet(badHeader)).toEqual({ kind: "corrupt", reason: "bad header" });

    const flipped = Buffer.from(buf);
    const at = flipped.indexOf("ABCD");
    flipped[at] = 0x42;
    expect(readSheet(flipped)).toEqual({ kind: "corrupt", reason: "checksum mismatch" });

    expect(readSheet(buf.subarray(0, 30))).toEqual({ kind: "corrupt", reason: "truncated file" });
    expect(readSheet(Buffer.alloc(0)).kind).toBe("corrupt");
  });

  it("is corrupt when the json is valid but the marks are the wrong length", () => {
    const buf = encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks: "ABC", lowConfidence: [] });
    expect(readSheet(buf)).toEqual({ kind: "corrupt", reason: "bad marks length" });
  });

  it("gives the same bytes for the same input", () => {
    const a = encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks: good, lowConfidence: [] });
    const b = encodeSheet({ candidateId: "C0000123", shiftId: "S1", marks: good, lowConfidence: [] });
    expect(a.equals(b)).toBe(true);
  });
});

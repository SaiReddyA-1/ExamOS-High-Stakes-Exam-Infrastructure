import { createHash } from "node:crypto";
import { CandidateIdSchema, ShiftIdSchema, type CandidateId, type ShiftId } from "./events/common.js";

// File layout: line 1 "PHSHEET1", line 2 JSON, line 3 sha256 hex of line 2, then padding bytes.
const HEADER = "PHSHEET1";
const MARKS_LENGTH = 150;
const MARK_PATTERN = /^[A-D-]+$/;

export interface SheetInput {
  candidateId: string | null;
  shiftId: ShiftId;
  /** 150 characters. A to D and "-" are readable; any other character is an unreadable mark. */
  marks: string;
  /** question numbers (1 to 150) the reader was unsure about */
  lowConfidence: number[];
  /** zero bytes appended after the checksum line, to give the file a realistic size */
  paddingBytes?: number;
}

export type SheetReadResult =
  | { kind: "read"; candidateId: CandidateId; shiftId: ShiftId; answers: string }
  | { kind: "unreadable"; candidateId: string | null; shiftId: ShiftId; partial: string; lowConfidence: number[] }
  | { kind: "corrupt"; reason: string };

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export function encodeSheet(input: SheetInput): Buffer {
  const json = JSON.stringify({
    candidateId: input.candidateId, shiftId: input.shiftId, marks: input.marks, lowConfidence: input.lowConfidence,
  });
  const text = `${HEADER}\n${json}\n${sha256Hex(json)}\n`;
  return Buffer.concat([Buffer.from(text, "utf8"), Buffer.alloc(input.paddingBytes ?? 256)]);
}

function corrupt(reason: string): SheetReadResult {
  return { kind: "corrupt", reason };
}

function parseBody(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Reads three header lines without decoding the padding as text. */
function splitLines(buf: Buffer): [string, string, string] | undefined {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < buf.length && lines.length < 3; i++) {
    if (buf[i] === 0x0a) {
      lines.push(buf.subarray(start, i).toString("utf8"));
      start = i + 1;
    }
  }
  const [a, b, c] = lines;
  return a === undefined || b === undefined || c === undefined ? undefined : [a, b, c];
}

export function readSheet(buf: Buffer): SheetReadResult {
  const lines = splitLines(buf);
  if (!lines) return corrupt("truncated file");
  const [header, json, checksum] = lines;
  if (header !== HEADER) return corrupt("bad header");
  if (checksum !== sha256Hex(json)) return corrupt("checksum mismatch");
  const body = parseBody(json);
  if (typeof body !== "object" || body === null) return corrupt("bad json");
  const { candidateId, shiftId, marks, lowConfidence } = body as Record<string, unknown>;
  const shift = ShiftIdSchema.safeParse(shiftId);
  if (!shift.success) return corrupt("bad shift");
  if (typeof marks !== "string" || marks.length !== MARKS_LENGTH) return corrupt("bad marks length");
  if (!Array.isArray(lowConfidence) || !lowConfidence.every((n) => Number.isInteger(n) && n >= 1 && n <= MARKS_LENGTH)) {
    return corrupt("bad low confidence list");
  }
  const id = CandidateIdSchema.safeParse(candidateId);
  if (id.success && lowConfidence.length === 0 && MARK_PATTERN.test(marks)) {
    return { kind: "read", candidateId: id.data, shiftId: shift.data, answers: marks };
  }
  return {
    kind: "unreadable",
    candidateId: id.success ? id.data : null,
    shiftId: shift.data,
    partial: marks,
    lowConfidence: lowConfidence as number[],
  };
}

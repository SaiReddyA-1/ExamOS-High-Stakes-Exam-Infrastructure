import { z } from "zod";
import { CandidateIdSchema, ShiftIdSchema, Sha256Schema } from "./events/common.js";
import { Decimal2Schema } from "./normalisation.js";

/** Bucket `snapshots`, key `revisions/<revisionNo>.ndjson`: one JSON object per line, sorted by candidateId. */
export const SNAPSHOT_BUCKET = "snapshots";
export const snapshotKey = (revisionNo: number): string => `revisions/${revisionNo}.ndjson`;

const QuestionChangeSchema = z.object({
  questionNo: z.number().int().min(1).max(150),
  yourAnswer: z.string(),
  before: z.string(),
  after: z.string(),
  delta: z.string(),
});

export const SnapshotExplanationSchema = z.object({
  previousRevision: z.number().int().positive(),
  /** null for a candidate who was not in the previous revision (a first published mark) */
  rawBefore: Decimal2Schema.nullable(),
  rawAfter: Decimal2Schema,
  normalisedBefore: Decimal2Schema.nullable(),
  normalisedAfter: Decimal2Schema.nullable(),
  questions: z.array(QuestionChangeSchema),
  normalisationNote: z.string().nullable(),
});
export type SnapshotExplanation = z.infer<typeof SnapshotExplanationSchema>;

export const SnapshotEntrySchema = z.object({
  candidateId: CandidateIdSchema,
  shiftId: ShiftIdSchema,
  sheetId: z.string().min(1),
  imageSha256: Sha256Schema,
  keyVersion: z.number().int().positive(),
  normalisationVersion: z.number().int().positive().nullable(),
  raw: Decimal2Schema,
  normalised: Decimal2Schema.nullable(),
  correct: z.number().int().nonnegative(),
  wrong: z.number().int().nonnegative(),
  blank: z.number().int().nonnegative(),
  dropped: z.number().int().nonnegative(),
  rank: z.number().int().positive().nullable(),
  selectedPost: z.string().nullable(),
  departmentId: z.string().nullable(),
  /** differs from the previous revision */
  changed: z.boolean(),
  explanation: SnapshotExplanationSchema.nullable(),
});
export type SnapshotEntry = z.infer<typeof SnapshotEntrySchema>;

export function parseSnapshotLine(line: string): SnapshotEntry {
  return SnapshotEntrySchema.parse(JSON.parse(line));
}

export function encodeSnapshotLine(entry: SnapshotEntry): string {
  return JSON.stringify(SnapshotEntrySchema.parse(entry));
}

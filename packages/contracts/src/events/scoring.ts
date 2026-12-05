import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema, IsoSchema, Sha256Schema, ShiftIdSchema } from "./common.js";

const KeyStateSchema = z.object({ accepted: z.array(z.string()), dropped: z.boolean() });

export const KeyChangeSchema = z.object({
  questionNo: z.number().int().min(1).max(150),
  before: KeyStateSchema,
  after: KeyStateSchema,
});
export type KeyChange = z.infer<typeof KeyChangeSchema>;

export const KeyPublishedSchema = z.object({
  shiftId: ShiftIdSchema,
  keyVersion: z.number().int().positive(),
  kind: z.enum(["provisional", "final"]),
  reason: z.string(),
  changes: z.array(KeyChangeSchema),
});
export type KeyPublished = z.infer<typeof KeyPublishedSchema>;

export const ObjectionCreatedSchema = z.object({
  objectionId: z.string().min(1),
  candidateId: CandidateIdSchema,
  amountPaise: z.number().int().nonnegative(),
});
export type ObjectionCreated = z.infer<typeof ObjectionCreatedSchema>;

export const ObjectionResolvedSchema = z.object({
  objectionId: z.string().min(1),
  candidateId: CandidateIdSchema,
  outcome: z.enum(["upheld", "rejected"]),
  keyVersion: z.number().int().positive(),
});
export type ObjectionResolved = z.infer<typeof ObjectionResolvedSchema>;

export const RescoreCompletedSchema = z.object({
  runId: z.string().min(1),
  shiftId: ShiftIdSchema,
  keyVersion: z.number().int().positive(),
  sheets: z.number().int().nonnegative(),
});
export type RescoreCompleted = z.infer<typeof RescoreCompletedSchema>;

export const ResultRevisionApprovedSchema = z.object({
  revisionNo: z.number().int().positive(),
  kind: z.enum(["provisional", "final", "correction"]),
  reason: z.string().min(1),
  publishAt: IsoSchema,
  snapshot: z.object({ objectKey: z.string().min(1), sha256: Sha256Schema, count: z.number().int().nonnegative() }),
  keyVersions: z.record(ShiftIdSchema, z.number().int().positive()),
  normalisationVersion: z.number().int().positive().nullable(),
  supersedes: z.number().int().positive().nullable(),
  changedCount: z.number().int().nonnegative(),
});
export type ResultRevisionApproved = z.infer<typeof ResultRevisionApprovedSchema>;

export const SelectionChangedSchema = z.object({
  departmentId: z.string().min(1),
  seq: z.number().int().positive(),
  revisionNo: z.number().int().positive(),
  reason: z.string(),
  publishAt: IsoSchema,
  added: z.array(z.object({ candidateId: CandidateIdSchema, postCode: z.string().min(1), rank: z.number().int().positive() })),
  removed: z.array(z.object({ candidateId: CandidateIdSchema, postCode: z.string().min(1) })),
});
export type SelectionChanged = z.infer<typeof SelectionChangedSchema>;

defineEvent("key.published", 1, KeyPublishedSchema);
defineEvent("objection.created", 1, ObjectionCreatedSchema);
defineEvent("objection.resolved", 1, ObjectionResolvedSchema);
defineEvent("rescore.completed", 1, RescoreCompletedSchema);
defineEvent("result.revision.approved", 1, ResultRevisionApprovedSchema);
defineEvent("selection.changed", 1, SelectionChangedSchema);

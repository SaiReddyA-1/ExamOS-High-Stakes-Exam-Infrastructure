import { z } from "zod";
import { defineEvent } from "../registry.js";
import { AnswersSchema, CandidateIdSchema, Sha256Schema, ShiftIdSchema } from "./common.js";

export const SheetReceivedSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema.nullable(),
  shiftId: ShiftIdSchema,
  batchId: z.string().min(1),
  hubId: z.string().min(1),
  objectKey: z.string().min(1),
  sha256: Sha256Schema,
});
export type SheetReceived = z.infer<typeof SheetReceivedSchema>;

export const SheetReadSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema,
  shiftId: ShiftIdSchema,
  /** 150 characters, A B C D or - */
  answers: AnswersSchema,
  source: z.enum(["machine", "manual"]),
  objectKey: z.string().min(1),
  sha256: Sha256Schema,
  readVersion: z.number().int().positive(),
});
export type SheetRead = z.infer<typeof SheetReadSchema>;

export const SheetReviewRequiredSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema.nullable(),
  shiftId: ShiftIdSchema,
  reason: z.enum(["unreadable", "conflict"]),
});
export type SheetReviewRequired = z.infer<typeof SheetReviewRequiredSchema>;

export const SheetReviewResolvedSchema = z.object({
  sheetId: z.string().min(1),
  outcome: z.enum(["keyed", "void"]),
  reason: z.string().nullable(),
});
export type SheetReviewResolved = z.infer<typeof SheetReviewResolvedSchema>;

export const SheetQuarantinedSchema = z.object({
  sheetRef: z.string().min(1),
  batchId: z.string().min(1),
  hubId: z.string().min(1),
  reason: z.literal("corrupt"),
});
export type SheetQuarantined = z.infer<typeof SheetQuarantinedSchema>;

export const SheetFlaggedSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema,
  reason: z.enum(["marked_absent", "conflict"]),
});
export type SheetFlagged = z.infer<typeof SheetFlaggedSchema>;

/**
 * Intake of one shift is closed (decided after the architecture audit): `sheetCount` scoreable sheets,
 * `sheetIdsHash` = sha256 hex of the sorted sheet ids joined by newlines. Scoring normalises only when its
 * active responses for the shift match both.
 */
export const IntakeClosedSchema = z.object({
  shiftId: ShiftIdSchema,
  sheetCount: z.number().int().nonnegative(),
  sheetIdsHash: Sha256Schema,
});
export type IntakeClosed = z.infer<typeof IntakeClosedSchema>;

defineEvent("sheet.received", 1, SheetReceivedSchema);
defineEvent("sheet.read", 1, SheetReadSchema);
defineEvent("sheet.review.required", 1, SheetReviewRequiredSchema);
defineEvent("sheet.review.resolved", 1, SheetReviewResolvedSchema);
defineEvent("sheet.quarantined", 1, SheetQuarantinedSchema);
defineEvent("sheet.flagged", 1, SheetFlaggedSchema);
defineEvent("intake.closed", 1, IntakeClosedSchema);

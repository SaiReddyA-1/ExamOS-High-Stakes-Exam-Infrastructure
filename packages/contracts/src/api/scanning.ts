import { z } from "zod";
import { AnswersSchema, CandidateIdSchema, IsoSchema, Sha256Schema, ShiftIdSchema } from "../events/common.js";
import { PageQuerySchema, pageOf } from "./common.js";

// POST /hub/batches (X-Api-Key)
export const CreateBatchRequestSchema = z.object({
  hubId: z.string().min(1),
  batchRef: z.string().min(1),
  shiftId: ShiftIdSchema,
  manifest: z.array(z.object({ sheetRef: z.string().min(1), sha256: Sha256Schema, size: z.number().int().positive() })),
});
export type CreateBatchRequest = z.infer<typeof CreateBatchRequestSchema>;
export const BatchStatusSchema = z.enum(["open", "complete"]);
export const CreateBatchResponseSchema = z.object({
  batchId: z.string().min(1),
  status: BatchStatusSchema,
  missing: z.array(z.string()),
});
// GET /hub/batches/:batchId
export const BatchViewSchema = z.object({
  status: BatchStatusSchema,
  expected: z.number().int().nonnegative(),
  stored: z.number().int().nonnegative(),
  missing: z.array(z.string()),
  rejected: z.array(z.object({ sheetRef: z.string(), reason: z.string() })),
});
export type BatchView = z.infer<typeof BatchViewSchema>;
// PUT /hub/batches/:batchId/sheets/:sheetRef: raw bytes; 201 stored, 200 already stored, 422 hash mismatch, 503 with Retry-After

// POST /centres/:centreId/attendance
export const AttendanceRequestSchema = z.object({
  records: z.array(
    z.object({
      candidateId: CandidateIdSchema,
      shiftId: ShiftIdSchema,
      status: z.enum(["present", "absent"]),
      recordedAt: IsoSchema,
    }),
  ),
});
export type AttendanceRequest = z.infer<typeof AttendanceRequestSchema>;

// review
export const ReviewItemSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema.nullable(),
  shiftId: ShiftIdSchema,
  reason: z.enum(["unreadable", "conflict"]),
  status: z.enum(["open", "resolved"]),
});
export const ReviewQueueResponseSchema = z.object({ items: z.array(ReviewItemSchema) });
export const ReviewSheetViewSchema = ReviewItemSchema.extend({
  partial: z.string().nullable(),
  lowConfidence: z.array(z.number().int()),
  /** path that streams the sheet through the service after an authorization check, never a storage URL */
  imagePath: z.string(),
});
export const ResolveSheetRequestSchema = z.union([
  z.object({ answers: AnswersSchema }),
  z.object({ void: z.literal(true), reason: z.string().min(1) }),
]);
export type ResolveSheetRequest = z.infer<typeof ResolveSheetRequestSchema>;

// GET /admin/batches, GET /admin/intake/:shiftId, POST /admin/intake/:shiftId/close
export const AdminBatchItemSchema = z.object({
  batchId: z.string(),
  hubId: z.string(),
  batchRef: z.string(),
  shiftId: ShiftIdSchema,
  status: BatchStatusSchema,
  expected: z.number().int().nonnegative(),
  stored: z.number().int().nonnegative(),
});
export const AdminBatchesResponseSchema = z.object({ items: z.array(AdminBatchItemSchema) });
export const IntakeViewSchema = z.object({
  shiftId: ShiftIdSchema,
  status: z.enum(["open", "closed"]),
  scoreable: z.number().int().nonnegative(),
  sheetSetHash: z.string().nullable(),
  openReviews: z.number().int().nonnegative(),
  incompleteBatches: z.number().int().nonnegative(),
  awaitingAttendance: z.number().int().nonnegative(),
});
/** Items of `error.blockers` on the 409 of the intake close route. */
export const IntakeBlockerSchema = z.object({
  /** ref: sheet id for open_review, unread_sheet (stored, not yet read) and awaiting_attendance; batch id for incomplete_batch */
  kind: z.enum(["open_review", "incomplete_batch", "awaiting_attendance", "unread_sheet"]),
  ref: z.string(),
});
export type IntakeBlocker = z.infer<typeof IntakeBlockerSchema>;

// B6 export: GET /admin/sheets?shiftId=&cursor=&limit= (sorted by sheetId)
export const SheetsQuerySchema = PageQuerySchema.extend({ shiftId: ShiftIdSchema.optional() });
export const SheetStatusSchema = z.enum([
  "stored",
  "read",
  "awaiting_attendance",
  "released",
  "in_review",
  "quarantined",
  "flagged_absent",
  "conflict",
  "void",
]);
export const SheetExportItemSchema = z.object({
  sheetId: z.string().min(1),
  sha256: Sha256Schema,
  candidateId: CandidateIdSchema.nullable(),
  shiftId: ShiftIdSchema,
  status: SheetStatusSchema,
  batchId: z.string(),
  sheetRef: z.string(),
  readVersion: z.number().int().nonnegative(),
});
export type SheetExportItem = z.infer<typeof SheetExportItemSchema>;
export const SheetsPageSchema = pageOf(SheetExportItemSchema);
// B6 export: GET /admin/manifest?batchId=
export const ManifestQuerySchema = z.object({ batchId: z.string().min(1) });
export const ManifestExportItemSchema = z.object({
  sheetRef: z.string(),
  sha256: Sha256Schema,
  status: z.enum(["missing", "stored", "rejected"]),
});
export const ManifestResponseSchema = z.object({ items: z.array(ManifestExportItemSchema) });

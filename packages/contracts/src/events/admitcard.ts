import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema, IsoSchema, ShiftIdSchema } from "./common.js";

export const AdmitcardRunStartedSchema = z.object({ runId: z.string().min(1), total: z.number().int().nonnegative() });
export type AdmitcardRunStarted = z.infer<typeof AdmitcardRunStartedSchema>;

/** Version 1: flat. */
export const AdmitcardIssuedV1Schema = z.object({
  cardId: z.string().min(1),
  candidateId: CandidateIdSchema,
  cardVersion: z.number().int().positive(),
  assignmentVersion: z.number().int().positive(),
  photoVersion: z.number().int().positive(),
  objectKey: z.string().min(1),
  qrToken: z.string().min(1),
  reason: z.enum(["bulk", "photo_updated", "reallocated"]),
  centreId: z.string().min(1),
  centreName: z.string(),
  shiftId: ShiftIdSchema,
  seatNo: z.number().int().positive(),
  maskedName: z.string(),
  issuedAt: IsoSchema,
});
export type AdmitcardIssuedV1 = z.infer<typeof AdmitcardIssuedV1Schema>;

/** Version 2: nested (scenario 17 only). */
export const AdmitcardIssuedV2Schema = z.object({
  card: z.object({
    id: z.string().min(1),
    version: z.number().int().positive(),
    objectKey: z.string().min(1),
    qrToken: z.string().min(1),
    issuedAt: IsoSchema,
  }),
  candidate: z.object({ id: CandidateIdSchema, maskedName: z.string() }),
  seat: z.object({
    centreId: z.string().min(1),
    centreName: z.string(),
    shiftId: ShiftIdSchema,
    seatNo: z.number().int().positive(),
    assignmentVersion: z.number().int().positive(),
  }),
  photoVersion: z.number().int().positive(),
  cause: z.enum(["bulk", "photo_updated", "reallocated"]),
});
export type AdmitcardIssuedV2 = z.infer<typeof AdmitcardIssuedV2Schema>;

export const AdmitcardInvalidatedSchema = z.object({
  cardId: z.string().min(1),
  candidateId: CandidateIdSchema,
  cardVersion: z.number().int().positive(),
  status: z.enum(["superseded", "withdrawn"]),
  reason: z.string(),
  at: IsoSchema,
});
export type AdmitcardInvalidated = z.infer<typeof AdmitcardInvalidatedSchema>;

defineEvent("admitcard.run.started", 1, AdmitcardRunStartedSchema);
defineEvent("admitcard.issued", 1, AdmitcardIssuedV1Schema);
defineEvent("admitcard.issued", 2, AdmitcardIssuedV2Schema);
defineEvent("admitcard.invalidated", 1, AdmitcardInvalidatedSchema);

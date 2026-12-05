import { z } from "zod";
import { defineEvent, registerUpcaster } from "../registry.js";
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

/**
 * v1 to v2 (scenario 17): the same fact regrouped, no field invented or dropped. A consumer that reads v2
 * calls `upcast(env, 2)` on a v1 delivery and handles one shape. The consume wrapper has already
 * validated the v1 payload, and `upcast` validates the result against the v2 schema.
 */
export function admitcardIssuedV1ToV2(p: AdmitcardIssuedV1): AdmitcardIssuedV2 {
  return {
    card: { id: p.cardId, version: p.cardVersion, objectKey: p.objectKey, qrToken: p.qrToken, issuedAt: p.issuedAt },
    candidate: { id: p.candidateId, maskedName: p.maskedName },
    seat: { centreId: p.centreId, centreName: p.centreName, shiftId: p.shiftId, seatNo: p.seatNo, assignmentVersion: p.assignmentVersion },
    photoVersion: p.photoVersion,
    cause: p.reason,
  };
}

registerUpcaster<AdmitcardIssuedV1>("admitcard.issued", 1, admitcardIssuedV1ToV2);

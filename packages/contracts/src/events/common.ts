import { z } from "zod";

export const CandidateIdSchema = z.string().regex(/^C\d{7}$/);
export type CandidateId = z.infer<typeof CandidateIdSchema>;

export const ShiftIdSchema = z.enum(["S1", "S2", "S3"]);
export type ShiftId = z.infer<typeof ShiftIdSchema>;
export const SHIFT_IDS = ShiftIdSchema.options;

/** ISO 8601 with an offset, for example 2026-12-20T10:00:00+05:30 or ...Z. */
export const IsoSchema = z.iso.datetime({ offset: true });
export type Iso = z.infer<typeof IsoSchema>;

export const PhotoRefSchema = z.object({
  version: z.number().int().positive(),
  objectKey: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PhotoRef = z.infer<typeof PhotoRefSchema>;

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const AnswersSchema = z.string().regex(/^[A-D-]{150}$/);

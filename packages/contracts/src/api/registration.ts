import { z } from "zod";
import { ApplicationConfirmedSchema } from "../events/registration.js";
import { CandidateIdSchema, DateOnlySchema, IsoSchema } from "../events/common.js";
import { RoleSchema } from "./common.js";

// POST /auth/login
export const LoginRequestSchema = z.union([
  z.object({ username: z.string().min(1), password: z.string().min(1) }),
  z.object({ candidateId: CandidateIdSchema, dob: DateOnlySchema }),
]);
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export const LoginResponseSchema = z.object({ token: z.string().min(1), role: RoleSchema });
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

// POST /applications (header Idempotency-Key)
export const FeeCategorySchema = z.enum(["general", "waived"]);
export const CreateApplicationRequestSchema = ApplicationConfirmedSchema.omit({
  candidateId: true,
  appliedAt: true,
  photo: true,
}).extend({ feeCategory: FeeCategorySchema });
export type CreateApplicationRequest = z.infer<typeof CreateApplicationRequestSchema>;
export const CreateApplicationResponseSchema = z.object({ candidateId: CandidateIdSchema, token: z.string().min(1) });
export type CreateApplicationResponse = z.infer<typeof CreateApplicationResponseSchema>;

// GET /me/application
export const MyApplicationSchema = z.object({
  candidateId: CandidateIdSchema,
  name: z.string(),
  dob: DateOnlySchema,
  phone: z.string(),
  whatsappOptIn: z.boolean(),
  districtPrefs: z.tuple([z.string(), z.string(), z.string()]),
  needs: z.object({ groundFloor: z.boolean(), scribe: z.boolean() }),
  postPrefs: z.array(z.string()),
  feeCategory: FeeCategorySchema,
  status: z.enum(["submitted", "confirmed"]),
  appliedAt: IsoSchema,
  confirmedAt: IsoSchema.nullable(),
  photoVersion: z.number().int().positive().nullable(),
});
export type MyApplication = z.infer<typeof MyApplicationSchema>;

// PUT /me/photo (raw PNG or JPEG, at most 200 KB)
export const PHOTO_MAX_BYTES = 200 * 1024;
export const PhotoResponseSchema = z.object({ photoVersion: z.number().int().positive() });

// POST /control/bulk-applicants
export const BulkApplicantsRequestSchema = z.object({
  count: z.number().int().positive(),
  seed: z.number().int(),
  groundPercent: z.number().min(0).max(100),
  scribePercent: z.number().min(0).max(100),
  districts: z.array(z.string().min(1)).min(1),
  posts: z.array(z.string().min(1)).min(1),
});
export type BulkApplicantsRequest = z.infer<typeof BulkApplicantsRequestSchema>;
export const BulkApplicantsResponseSchema = z.object({ created: z.number().int().nonnegative() });

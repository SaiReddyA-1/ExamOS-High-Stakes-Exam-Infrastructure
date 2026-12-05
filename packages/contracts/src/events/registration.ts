import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema, DateOnlySchema, IsoSchema, PhotoRefSchema } from "./common.js";

export const ApplicationSubmittedSchema = z.object({
  candidateId: CandidateIdSchema,
  feeCategory: z.enum(["general", "waived"]),
  appliedAt: IsoSchema,
});
export type ApplicationSubmitted = z.infer<typeof ApplicationSubmittedSchema>;

export const ApplicationConfirmedSchema = z.object({
  candidateId: CandidateIdSchema,
  name: z.string().min(1),
  dob: DateOnlySchema,
  phone: z.string().min(1),
  whatsappOptIn: z.boolean(),
  districtPrefs: z.tuple([z.string(), z.string(), z.string()]),
  needs: z.object({ groundFloor: z.boolean(), scribe: z.boolean() }),
  appliedAt: IsoSchema,
  photo: PhotoRefSchema,
  postPrefs: z.array(z.string()),
});
export type ApplicationConfirmed = z.infer<typeof ApplicationConfirmedSchema>;

export const PhotoUpdatedSchema = z.object({ candidateId: CandidateIdSchema, photo: PhotoRefSchema });
export type PhotoUpdated = z.infer<typeof PhotoUpdatedSchema>;

defineEvent("application.submitted", 1, ApplicationSubmittedSchema);
defineEvent("application.confirmed", 1, ApplicationConfirmedSchema);
defineEvent("photo.updated", 1, PhotoUpdatedSchema);

import { z } from "zod";
import { CandidateIdSchema } from "../events/common.js";
import { PageQuerySchema, pageOf } from "./common.js";

// GET /admin/admit-cards/runs/:runId
export const CardRunViewSchema = z.object({
  runId: z.string().min(1),
  total: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  status: z.enum(["running", "completed"]),
});
export type CardRunView = z.infer<typeof CardRunViewSchema>;
export const CardRunsResponseSchema = z.object({ items: z.array(CardRunViewSchema) });

export const CardStatusSchema = z.enum(["valid", "superseded", "withdrawn"]);
// B6 export: GET /admin/admit-cards/cards?cursor=&limit= (sorted by candidateId, version)
export const CardsQuerySchema = PageQuerySchema;
export const CardExportItemSchema = z.object({
  cardId: z.string().min(1),
  candidateId: CandidateIdSchema,
  version: z.number().int().positive(),
  status: CardStatusSchema,
  qrToken: z.string().min(1),
  objectKey: z.string().min(1),
  assignmentVersion: z.number().int().positive(),
  photoVersion: z.number().int().positive(),
});
export type CardExportItem = z.infer<typeof CardExportItemSchema>;
export const CardsPageSchema = pageOf(CardExportItemSchema);

// PUT /control/event-versions (scenario 17)
export const EventVersionsRequestSchema = z.object({
  "admitcard.issued": z.union([z.tuple([z.literal(1)]), z.tuple([z.literal(1), z.literal(2)]), z.tuple([z.literal(2)])]),
});

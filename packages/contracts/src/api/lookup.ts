import { z } from "zod";
import { CandidateIdSchema, DateOnlySchema, IsoSchema, ShiftIdSchema } from "../events/common.js";
import { SnapshotExplanationSchema } from "../snapshot.js";
import { Decimal2Schema } from "../normalisation.js";

// POST /public/results/lookup
export const LookupRequestSchema = z.object({ candidateId: CandidateIdSchema, dob: DateOnlySchema });
export type LookupRequest = z.infer<typeof LookupRequestSchema>;

// One revision's result for the candidate. Only built for revisions whose publishAt has passed (publish gate, INV6).
export const ResultEntryViewSchema = z.object({
  shiftId: ShiftIdSchema,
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
});
export type ResultEntryView = z.infer<typeof ResultEntryViewSchema>;
export const RevisionViewSchema = z.object({
  revisionNo: z.number().int().positive(),
  kind: z.enum(["provisional", "final", "correction"]),
  reason: z.string(),
  publishAt: IsoSchema,
  entry: ResultEntryViewSchema,
  explanation: SnapshotExplanationSchema.nullable(),
});
export type RevisionView = z.infer<typeof RevisionViewSchema>;
export const LookupResponseSchema = z.union([
  z.object({ published: z.literal(false), publishAt: IsoSchema.nullable(), now: IsoSchema }),
  z.object({ published: z.literal(true), now: IsoSchema, current: RevisionViewSchema, revisions: z.array(RevisionViewSchema) }),
]);
export type LookupResponse = z.infer<typeof LookupResponseSchema>;

// GET /public/verify/:token
export const VerifyResponseSchema = z.object({
  valid: z.boolean(),
  status: z.enum(["valid", "superseded", "withdrawn", "unknown"]),
  cardVersion: z.number().int().positive().nullable(),
  candidateId: CandidateIdSchema.nullable(),
  maskedName: z.string().nullable(),
  centreName: z.string().nullable(),
  shiftId: ShiftIdSchema.nullable(),
  seatNo: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
});
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;

// GET /me/status, GET /me/results
export const TimelineItemSchema = z.object({
  eventId: z.string(),
  occurredAt: IsoSchema,
  type: z.string(),
  summary: z.record(z.string(), z.unknown()),
  traceId: z.string(),
});
export const MyStatusSchema = z.object({ candidateId: CandidateIdSchema, timeline: z.array(TimelineItemSchema) });
export const MyResultsResponseSchema = z.object({ revisions: z.array(RevisionViewSchema) });

// GET /helpdesk/candidates/:candidateId (masked)
export const HelpdeskCandidateSchema = z.object({
  candidateId: CandidateIdSchema,
  maskedName: z.string(),
  maskedPhone: z.string(),
  timeline: z.array(TimelineItemSchema),
});

// departments
export const DepartmentSelectionsQuerySchema = z.object({ revision: z.coerce.number().int().positive().optional() });
export const DepartmentSelectionsResponseSchema = z.object({
  revisionNo: z.number().int().positive(),
  items: z.array(z.object({ candidateId: CandidateIdSchema, postCode: z.string(), rank: z.number().int().positive() })),
});
export const DepartmentChangesQuerySchema = z.object({ sinceSeq: z.coerce.number().int().nonnegative().default(0) });
export const DepartmentChangesResponseSchema = z.object({
  items: z.array(z.object({ seq: z.number().int().positive(), revisionNo: z.number().int().positive(), body: z.unknown() })),
});

// admin
export const AlertViewSchema = z.object({
  eventId: z.string(),
  code: z.string(),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string(),
  context: z.record(z.string(), z.unknown()),
  occurredAt: IsoSchema,
  acknowledged: z.boolean(),
});
export const AlertsResponseSchema = z.object({ items: z.array(AlertViewSchema) });
export const OverviewResponseSchema = z.object({ counts: z.record(z.string(), z.number().int().nonnegative()) });
// POST /control/synthetic-revision (candidate n has dob 1990-01-01 plus (n mod 9000) days)
export const SyntheticRevisionRequestSchema = z.object({
  count: z.number().int().positive(),
  seed: z.number().int(),
  publishAt: IsoSchema,
});

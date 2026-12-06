import { z } from "zod";
import { CandidateIdSchema, IsoSchema, ShiftIdSchema } from "../events/common.js";
import { KeyChangeSchema } from "../events/scoring.js";
import { Decimal2Schema, Decimal6Schema, MarkingSchemeSchema } from "../normalisation.js";
import { PageQuerySchema, pageOf } from "./common.js";

const QuestionNoSchema = z.number().int().min(1).max(150);

// PUT /admin/keys/:shiftId/provisional
export const PutProvisionalKeyRequestSchema = z.object({
  items: z.array(z.object({ questionNo: QuestionNoSchema, accepted: z.array(z.string().min(1)).min(1) })),
  marking: MarkingSchemeSchema.optional(),
});
// POST /admin/keys/:shiftId/revisions
export const KeyRevisionRequestSchema = z.object({
  reason: z.string().min(1),
  final: z.boolean(),
  /** the key version the caller saw as latest: a stale or repeated submit gets 409 KEY_VERSION_CHANGED (audit D1) */
  baseVersion: z.number().int().positive().optional(),
  changes: z.array(
    z.object({
      questionNo: QuestionNoSchema,
      accepted: z.array(z.string().min(1)).optional(),
      dropped: z.boolean().optional(),
    }),
  ),
});
// GET /keys/:shiftId
export const KeyVersionViewSchema = z.object({
  keyVersion: z.number().int().positive(),
  kind: z.enum(["provisional", "final"]),
  reason: z.string(),
  publishedAt: IsoSchema,
  marking: MarkingSchemeSchema,
  changes: z.array(KeyChangeSchema),
});
export const KeysResponseSchema = z.object({ shiftId: ShiftIdSchema, versions: z.array(KeyVersionViewSchema) });

// objections
export const CreateObjectionRequestSchema = z.object({
  questionNo: QuestionNoSchema,
  claim: z.string().min(1).max(2000),
  shiftId: ShiftIdSchema.optional(),
});
export const CreateObjectionResponseSchema = z.object({ objectionId: z.string().min(1) });
export const ObjectionViewSchema = z.object({
  objectionId: z.string(),
  shiftId: ShiftIdSchema,
  questionNo: QuestionNoSchema,
  claim: z.string(),
  status: z.enum(["awaiting_payment", "filed", "upheld", "rejected"]),
  refundStatus: z.enum(["requested", "completed"]).nullable(),
});
export const MyObjectionsResponseSchema = z.object({ items: z.array(ObjectionViewSchema) });
export const ObjectionWindowRequestSchema = z.object({ closesAt: IsoSchema });

// pipeline
export const PipelineStepSchema = z.object({
  step: z.string(),
  status: z.enum(["pending", "running", "done", "failed"]),
  error: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
});
export const PipelineRunSchema = z.object({
  id: z.string(),
  trigger: z.string(),
  status: z.enum(["running", "completed", "failed"]),
  steps: z.array(PipelineStepSchema),
});
export const PipelineResponseSchema = z.object({ items: z.array(PipelineRunSchema) });

// POST /admin/normalisation/versions (an override replaces a stored parameter with a 6 place decimal string)
export const NormalisationRequestSchema = z.object({
  reason: z.string().min(1),
  overrides: z.record(ShiftIdSchema, z.object({ mean: Decimal6Schema, sd: Decimal6Schema })).optional(),
});
// B6 export: GET /admin/normalisation/versions/:version
export const NormalisationVersionViewSchema = z.object({
  version: z.number().int().positive(),
  reason: z.string(),
  keyVersions: z.record(ShiftIdSchema, z.number().int().positive()),
  overall: z.object({ mean: Decimal6Schema, sd: Decimal6Schema }),
  shifts: z.record(ShiftIdSchema, z.object({ mean: Decimal6Schema, sd: Decimal6Schema, n: z.number().int().nonnegative() })),
});
export type NormalisationVersionView = z.infer<typeof NormalisationVersionViewSchema>;

// revisions
export const RevisionKindSchema = z.enum(["provisional", "final", "correction"]);
export const CreateRevisionRequestSchema = z.object({ kind: RevisionKindSchema, reason: z.string().min(1) });
export const RevisionSummarySchema = z.object({
  revisionNo: z.number().int().positive(),
  kind: RevisionKindSchema,
  reason: z.string(),
  status: z.enum(["draft", "approved"]),
  publishAt: IsoSchema.nullable(),
  entryCount: z.number().int().nonnegative(),
  supersedes: z.number().int().positive().nullable(),
});
export const RevisionsResponseSchema = z.object({ items: z.array(RevisionSummarySchema) });
export const RevisionDetailSchema = RevisionSummarySchema.extend({ gateEvidence: z.unknown().nullable() });
/** publishAt must be at least 60 s ahead; a failing gate gives 409 with `error.blockers` of GateBlocker. */
export const ApproveRevisionRequestSchema = z.object({ publishAt: IsoSchema });
export const GateBlockerSchema = z.object({ gate: z.string(), detail: z.string() });

export const PutPostsRequestSchema = z.object({
  posts: z.array(z.object({ postCode: z.string().min(1), departmentId: z.string().min(1), vacancies: z.number().int().nonnegative() })),
});
export const MeritRebuildRequestSchema = z.object({ revisionNo: z.number().int().positive() });
export const MeritRebuildResponseSchema = z.object({ match: z.boolean(), storedHash: z.string(), rebuiltHash: z.string() });
export const DeleteMeritRequestSchema = MeritRebuildRequestSchema;

// B4: GET /admin/candidates/:candidateId/marks (controller only). There is NO candidate marks route on scoring:
// a candidate reads marks only through lookup, which applies the publish gate.
export const CandidateMarksViewSchema = z.object({
  candidateId: CandidateIdSchema,
  shiftId: ShiftIdSchema,
  sheetId: z.string(),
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
  explanation: z.unknown().nullable(),
});

// B6 export: GET /admin/scores?shiftId=&keyVersion=&cursor=&limit= (sorted by sheetId)
export const ScoresQuerySchema = PageQuerySchema.extend({
  shiftId: ShiftIdSchema.optional(),
  keyVersion: z.coerce.number().int().positive().optional(),
});
export const ScoreExportItemSchema = z.object({
  sheetId: z.string().min(1),
  candidateId: CandidateIdSchema,
  shiftId: ShiftIdSchema,
  keyVersion: z.number().int().positive(),
  raw: Decimal2Schema,
  correct: z.number().int().nonnegative(),
  wrong: z.number().int().nonnegative(),
  blank: z.number().int().nonnegative(),
  dropped: z.number().int().nonnegative(),
});
export type ScoreExportItem = z.infer<typeof ScoreExportItemSchema>;
export const ScoresPageSchema = pageOf(ScoreExportItemSchema);

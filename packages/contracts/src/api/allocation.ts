import { z } from "zod";
import { CandidateIdSchema, ShiftIdSchema } from "../events/common.js";
import { PageQuerySchema, pageOf } from "./common.js";

const SeatTypeSchema = z.enum(["general", "ground", "scribe"]);
const CapacitySchema = z.object({
  general: z.number().int().nonnegative(),
  ground: z.number().int().nonnegative(),
  scribe: z.number().int().nonnegative(),
});
export const CentreSchema = z.object({
  centreId: z.string().min(1),
  name: z.string(),
  address: z.string(),
  district: z.string(),
  shifts: z.object({ S1: CapacitySchema, S2: CapacitySchema, S3: CapacitySchema }),
});
export type Centre = z.infer<typeof CentreSchema>;
// PUT /admin/centres, GET /admin/centres
export const PutCentresRequestSchema = z.object({ centres: z.array(CentreSchema) });
export const CentresResponseSchema = PutCentresRequestSchema;

// POST /admin/allocation/runs gives 202 { runId }
export const StartRunRequestSchema = z.object({ seed: z.number().int().optional() });
export const RunViewSchema = z.object({
  runId: z.string().min(1),
  kind: z.enum(["full", "amendment"]),
  status: z.enum(["queued", "running", "completed", "failed"]),
  seed: z.number().int().nullable(),
  inputHash: z.string().nullable(),
  resultHash: z.string().nullable(),
  assigned: z.number().int().nonnegative(),
  unplaced: z.number().int().nonnegative(),
});
export type RunView = z.infer<typeof RunViewSchema>;
export const RunsResponseSchema = z.object({ items: z.array(RunViewSchema) });

// POST /admin/allocation/verify
export const VerifyAllocationResponseSchema = z.object({
  match: z.boolean(),
  storedHash: z.string(),
  recomputedHash: z.string(),
});
// POST /admin/centres/:centreId/cancel gives 202 { runId }
export const CancelCentreRequestSchema = z.object({ reason: z.string().min(1) });

// GET /admin/allocation/occupancy
export const OccupancyResponseSchema = z.object({
  items: z.array(
    z.object({
      centreId: z.string(),
      shiftId: ShiftIdSchema,
      seatType: SeatTypeSchema,
      capacity: z.number().int().nonnegative(),
      assigned: z.number().int().nonnegative(),
    }),
  ),
});
// GET /me/seat
export const MySeatSchema = z.object({
  candidateId: CandidateIdSchema,
  assignmentVersion: z.number().int().positive(),
  centre: z.object({ id: z.string(), name: z.string(), address: z.string(), district: z.string() }),
  shift: z.object({ id: ShiftIdSchema, date: z.string(), reportingTime: z.string() }),
  seatNo: z.number().int().positive(),
  seatType: SeatTypeSchema,
});

// B6 export: GET /admin/allocation/assignments?runId=&status=active&cursor=&limit= (limit at most 5,000, sorted by candidateId)
export const AssignmentsQuerySchema = PageQuerySchema.extend({
  runId: z.string().min(1).optional(),
  status: z.enum(["active", "superseded"]).default("active"),
});
export const AssignmentExportItemSchema = z.object({
  candidateId: CandidateIdSchema,
  version: z.number().int().positive(),
  centreId: z.string(),
  shiftId: ShiftIdSchema,
  seatNo: z.number().int().positive(),
  seatType: SeatTypeSchema,
  status: z.enum(["active", "superseded"]),
  runId: z.string(),
});
export type AssignmentExportItem = z.infer<typeof AssignmentExportItemSchema>;
export const AssignmentsPageSchema = pageOf(AssignmentExportItemSchema);
// B6 export: GET /admin/allocation/unplaced?cursor=&limit=
export const UnplacedExportItemSchema = z.object({
  candidateId: CandidateIdSchema,
  reason: z.string(),
  runId: z.string(),
});
export type UnplacedExportItem = z.infer<typeof UnplacedExportItemSchema>;
export const UnplacedPageSchema = pageOf(UnplacedExportItemSchema);

// POST /control/synthetic-load
export const SyntheticLoadRequestSchema = z.object({
  applicants: z.number().int().positive(),
  centres: z.number().int().positive(),
  seed: z.number().int(),
  /** the next full run writes assignments and hashes and emits only allocation.completed */
  dryRun: z.boolean().optional(),
});

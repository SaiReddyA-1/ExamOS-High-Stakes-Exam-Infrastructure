import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema, ShiftIdSchema } from "./common.js";

export const AllocationCompletedSchema = z.object({
  runId: z.string().min(1),
  kind: z.enum(["full", "amendment"]),
  inputHash: z.string().min(1),
  resultHash: z.string().min(1),
  assigned: z.number().int().nonnegative(),
  unplaced: z.number().int().nonnegative(),
});
export type AllocationCompleted = z.infer<typeof AllocationCompletedSchema>;

export const SeatAssignedSchema = z.object({
  candidateId: CandidateIdSchema,
  assignmentVersion: z.number().int().positive(),
  centre: z.object({ id: z.string().min(1), name: z.string(), address: z.string(), district: z.string() }),
  shift: z.object({ id: ShiftIdSchema, date: z.string().min(1), reportingTime: z.string().min(1) }),
  seatNo: z.number().int().positive(),
  seatType: z.enum(["general", "ground", "scribe"]),
  reason: z.enum(["initial", "centre_cancelled"]),
  runId: z.string().min(1),
  previous: z.object({ centreId: z.string().min(1), shiftId: ShiftIdSchema, seatNo: z.number().int().positive() }).nullable(),
});
export type SeatAssigned = z.infer<typeof SeatAssignedSchema>;

export const CentreCancelledSchema = z.object({
  centreId: z.string().min(1),
  reason: z.string(),
  affected: z.number().int().nonnegative(),
});
export type CentreCancelled = z.infer<typeof CentreCancelledSchema>;

defineEvent("allocation.completed", 1, AllocationCompletedSchema);
defineEvent("seat.assigned", 1, SeatAssignedSchema);
defineEvent("centre.cancelled", 1, CentreCancelledSchema);

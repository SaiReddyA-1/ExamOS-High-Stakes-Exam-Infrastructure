import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema } from "./common.js";

export const FeePaidSchema = z.object({
  candidateId: CandidateIdSchema,
  orderId: z.string().min(1),
  attemptId: z.string().min(1).nullable(),
  amountPaise: z.number().int().nonnegative(),
  method: z.enum(["gateway", "waiver"]),
  gatewayTxnId: z.string().min(1).nullable(),
});
export type FeePaid = z.infer<typeof FeePaidSchema>;

export const ObjectionFeePaidSchema = z.object({
  objectionId: z.string().min(1),
  candidateId: CandidateIdSchema,
  orderId: z.string().min(1),
  amountPaise: z.number().int().nonnegative(),
});
export type ObjectionFeePaid = z.infer<typeof ObjectionFeePaidSchema>;

export const RefundCompletedSchema = z.object({
  refundId: z.string().min(1),
  /** null for the automatic refund of a surplus charge */
  objectionId: z.string().min(1).nullable(),
  candidateId: CandidateIdSchema,
  amountPaise: z.number().int().nonnegative(),
  gatewayRefundId: z.string().min(1),
});
export type RefundCompleted = z.infer<typeof RefundCompletedSchema>;

defineEvent("fee.paid", 1, FeePaidSchema);
defineEvent("objection.fee.paid", 1, ObjectionFeePaidSchema);
defineEvent("refund.completed", 1, RefundCompletedSchema);

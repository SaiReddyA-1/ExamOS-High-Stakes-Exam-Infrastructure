// Same shapes as packages/contracts/src/api/simulators.ts (GatewayLedgerSchema, GatewayFaultsSchema). Kept here until the main session
// exports that file from @ph/contracts (api/index.ts is not owned by P1-AB); then this file is replaced by the import.
import { z } from "zod";
const IsoSchema = z.iso.datetime({ offset: true });

// Payment gateway simulator (port 4101). Ledger rule: items in the order they happened, `seq` from 1, paise, ISO times.

/** A charge is `succeeded` or `failed` (declined). A refund is `completed`. A settled charge is a succeeded charge with no refund. */
export const GatewayLedgerEntrySchema = z.object({
  seq: z.number().int().positive(),
  kind: z.enum(["charge", "refund"]),
  attemptRef: z.string().min(1),
  orderRef: z.string().min(1),
  gatewayTxnId: z.string().min(1).nullable(),
  /** for a refund: the gateway transaction id of the charge it returns; null for a charge */
  refundOf: z.string().min(1).nullable(),
  amountPaise: z.number().int().nonnegative(),
  status: z.enum(["succeeded", "failed", "completed"]),
  /** for a refund: the refund reference the platform sent; null for a charge */
  refundRef: z.string().min(1).nullable(),
  at: IsoSchema,
});
export type GatewayLedgerEntry = z.infer<typeof GatewayLedgerEntrySchema>;
export const GatewayLedgerSchema = z.object({ items: z.array(GatewayLedgerEntrySchema) });
export type GatewayLedger = z.infer<typeof GatewayLedgerSchema>;

/**
 * PUT /control/faults on the gateway replaces the whole fault set. Counters count down as they are used.
 * `callbackDelaysMs[i]` is the delay of callback copy i in business time (the injectable clock), 0 when missing.
 */
export const GatewayFaultsSchema = z
  .object({
    seed: z.number().int().default(1),
    /** the next N new payments are processed (and recorded) but never answered */
    timeoutNext: z.number().int().min(0).default(0),
    /** how many copies of each callback are sent (same event id) */
    callbackCopies: z.number().int().min(0).max(10).default(1),
    callbackDelaysMs: z.array(z.number().int().min(0)).default([]),
    /** the next `count` status queries answer `pending` or carry a wrong amount instead of the truth */
    statusQuery: z.object({ mode: z.enum(["truth", "pending", "wrong"]), count: z.number().int().min(0) }).default({ mode: "truth", count: 0 }),
    /** the next N new payments are declined (a definite failure) */
    declineNext: z.number().int().min(0).default(0),
    /** percent of new payments declined, decided by a hash of the seed and the attempt reference */
    failRate: z.number().min(0).max(100).default(0),
    refundTimeoutNext: z.number().int().min(0).default(0),
    down: z.boolean().default(false),
  })
  .strict();
export type GatewayFaults = z.infer<typeof GatewayFaultsSchema>;

import { z } from "zod";
import { IsoSchema } from "../events/common.js";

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

// Scanning hub simulator (port 4104), GET /control/ledger. Same ledger rule: items in the order they happened, `seq` from 1.
/**
 * `declared`: every manifest entry once, when the hub posts the batch. `sent`, `truncated` and `rejected` are real PUTs
 * (`truncated` sent fewer bytes than declared). `retry`: a 503 answered with Retry-After. `broken`: an entry not sent because the hub stopped on command.
 */
export const HubLedgerEntrySchema = z.object({
  seq: z.number().int().positive(),
  batchRef: z.string().min(1),
  sheetRef: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  outcome: z.enum(["declared", "sent", "truncated", "rejected", "retry", "broken"]),
  /** declared size of the sheet in bytes */
  size: z.number().int().nonnegative(),
  /** HTTP status of the PUT; null for declared and broken */
  httpStatus: z.number().int().nullable(),
  at: IsoSchema,
});
export type HubLedgerEntry = z.infer<typeof HubLedgerEntrySchema>;
export const HubLedgerSchema = z.object({ items: z.array(HubLedgerEntrySchema) });
export type HubLedger = z.infer<typeof HubLedgerSchema>;

// SMS vendor (port 4102) and WhatsApp vendor (port 4103), GET /control/ledger. One entry per message the vendor accepted
// with a 202, in the order it happened. A refused call (429, 503) is not a send and is not in the ledger.
// `delivered` and `dropped` are what the vendor really did with the message; `dropped` is the silent loss (accepted, never delivered).
// A repeat of a clientRef is a real second send and a second entry (the vendor does not dedupe).
export const MessageLedgerEntrySchema = z.object({
  seq: z.number().int().positive(),
  messageRef: z.string().min(1),
  /** the reference our side sent (the delivery id) */
  clientRef: z.string().min(1),
  candidateId: z.string().regex(/^C\d{7}$/),
  notificationId: z.string().min(1),
  channel: z.enum(["sms", "whatsapp"]),
  status: z.enum(["delivered", "dropped"]),
  at: IsoSchema,
  /** the real clock second (epoch seconds) the vendor accepted it in: the rate check groups on this */
  second: z.number().int().positive(),
});
export type MessageLedgerEntry = z.infer<typeof MessageLedgerEntrySchema>;
export const SmsLedgerSchema = z.object({ items: z.array(MessageLedgerEntrySchema) });
export type SmsLedger = z.infer<typeof SmsLedgerSchema>;
export const WhatsappLedgerSchema = z.object({ items: z.array(MessageLedgerEntrySchema) });
export type WhatsappLedger = z.infer<typeof WhatsappLedgerSchema>;

const VendorFaultFields = {
  seed: z.number().int().default(1),
  /** messages accepted in one real second; the next call in that second gets 429 */
  ratePerSecond: z.number().int().min(1).default(100),
  /** percent accepted and then never delivered, decided by a hash of the seed and the clientRef */
  dropPercent: z.number().min(0).max(100).default(0),
  down: z.boolean().default(false),
  /** percent of calls answered 503 (decided by a hash of the seed, the clientRef and the call number) */
  errorRate: z.number().min(0).max(100).default(0),
  /** real milliseconds every call waits before it answers */
  slowMs: z.number().int().min(0).default(0),
  /** business time (the injectable clock) between accepting a message and its delivery receipt */
  receiptDelayMs: z.number().int().min(0).default(0),
  /** false: no receipt is sent, the status query is the only signal */
  receiptCallbacks: z.boolean().default(true),
};

export const SmsFaultsSchema = z.object({ ...VendorFaultFields, dropPercent: z.number().min(0).max(100).default(2) }).strict();
export type SmsFaults = z.infer<typeof SmsFaultsSchema>;
export const WhatsappFaultsSchema = z
  .object({ ...VendorFaultFields, ratePerSecond: z.number().int().min(1).default(80), receiptDelayMs: z.number().int().min(0).default(20 * 60 * 1000) })
  .strict();
export type WhatsappFaults = z.infer<typeof WhatsappFaultsSchema>;

/** GET /control/stats on both vendors. `maxAcceptedPerSecond` is the most messages accepted in one real second since the last reset. */
export const VendorStatsSchema = z.object({
  accepted: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  maxAcceptedPerSecond: z.number().int().nonnegative(),
  maxCallsPerSecond: z.number().int().nonnegative(),
  /** WhatsApp only: units billed so far (one per accepted message) */
  billedUnits: z.number().int().nonnegative(),
});
export type VendorStats = z.infer<typeof VendorStatsSchema>;

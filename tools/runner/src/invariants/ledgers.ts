// Simulator ledgers ("what really happened" at the external party). The minimum fields are
// frozen in TASKS.md "Clarified at skeleton merge"; the simulator packages add the exact zod
// schemas to @ph/contracts (GatewayLedgerSchema, HubLedgerSchema). Until those merge, these
// local copies carry exactly the minimum fields and let any added field through.
// P1-G switches to the contracts schemas when P1-AB and P1-E are merged.
import { z } from "zod";
import type { SimulatorClient } from "../clients/simulators.js";

export const GatewayLedgerEntrySchema = z.object({
  seq: z.number().int().positive(),
  kind: z.enum(["charge", "refund"]),
  attemptRef: z.string(),
  orderRef: z.string(),
  gatewayTxnId: z.string().nullable(),
  refundOf: z.string().nullable(),
  amountPaise: z.number().int().nonnegative(),
  status: z.string(),
}).loose();
export type GatewayLedgerEntry = z.infer<typeof GatewayLedgerEntrySchema>;
export const GatewayLedgerSchema = z.object({ items: z.array(GatewayLedgerEntrySchema) });

export const HubLedgerEntrySchema = z.object({
  seq: z.number().int().positive(),
  batchRef: z.string(),
  sheetRef: z.string(),
  sha256: z.string(),
  outcome: z.string(),
}).loose();
export type HubLedgerEntry = z.infer<typeof HubLedgerEntrySchema>;
export const HubLedgerSchema = z.object({ items: z.array(HubLedgerEntrySchema) });

export async function gatewayLedger(sim: SimulatorClient): Promise<GatewayLedgerEntry[]> {
  return GatewayLedgerSchema.parse(await sim.ledger()).items;
}

export async function hubLedger(sim: SimulatorClient): Promise<HubLedgerEntry[]> {
  return HubLedgerSchema.parse(await sim.ledger()).items;
}

// A gateway status counts as a success only when it says so; every other word (failed,
// declined, pending, timeout) is not money taken.
export const isSucceeded = (status: string): boolean => status === "succeeded" || status === "success";

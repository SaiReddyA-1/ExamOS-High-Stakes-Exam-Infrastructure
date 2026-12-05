// Simulator ledgers ("what really happened" at the external party), parsed with the
// simulator schemas in @ph/contracts (api/simulators.ts), so a drift in either simulator
// shows up as a parse error instead of a quiet miscount.
import { simulatorsApi } from "@ph/contracts";
import type { SimulatorClient } from "../clients/simulators.js";

export type GatewayLedgerEntry = simulatorsApi.GatewayLedgerEntry;
export type HubLedgerEntry = simulatorsApi.HubLedgerEntry;

export async function gatewayLedger(sim: SimulatorClient): Promise<GatewayLedgerEntry[]> {
  return simulatorsApi.GatewayLedgerSchema.parse(await sim.ledger()).items;
}

export async function hubLedger(sim: SimulatorClient): Promise<HubLedgerEntry[]> {
  return simulatorsApi.HubLedgerSchema.parse(await sim.ledger()).items;
}

// Money taken: a charge counts only when `succeeded` (a declined charge is `failed`).
export const isChargeTaken = (e: GatewayLedgerEntry): boolean => e.kind === "charge" && e.status === "succeeded";
// Money returned: a refund is recorded once it is done, as `completed`.
export const isRefundDone = (e: GatewayLedgerEntry): boolean => e.kind === "refund" && e.status === "completed";

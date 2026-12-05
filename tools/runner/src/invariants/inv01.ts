// INV1: no applicant is charged the exam fee more than once; an upheld objection is refunded
// exactly once. The evidence is the gateway simulator's own ledger (what money really moved),
// compared with the orders the runner paid itself (ctx.world.payers) and with the platform's
// ledger totals (GET /admin/summary on payments).
import { paymentsApi } from "@ph/contracts";
import type { Evidence } from "../contract-shapes.js";
import type { PayerRecord } from "../world.js";
import { gatewayLedger, isChargeTaken, isRefundDone } from "./ledgers.js";
import type { GatewayLedgerEntry } from "./ledgers.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

type Summary = ReturnType<typeof paymentsApi.PaymentsSummarySchema.parse>;

// A refund names the charge it returns by gateway transaction id (or by attempt ref).
function refundedCharges(ledger: readonly GatewayLedgerEntry[]): Map<string, number> {
  const refunds = new Map<string, number>();
  for (const e of ledger) {
    if (!isRefundDone(e) || e.refundOf === null) continue;
    refunds.set(e.refundOf, (refunds.get(e.refundOf) ?? 0) + 1);
  }
  return refunds;
}

const chargeKeys = (c: GatewayLedgerEntry): string[] => [c.gatewayTxnId, c.attemptRef].filter((k): k is string => k !== null);

// Settled = succeeded and not refunded. At most one per order.
export function settledByOrder(ledger: readonly GatewayLedgerEntry[]): Map<string, GatewayLedgerEntry[]> {
  const refunded = refundedCharges(ledger);
  const out = new Map<string, GatewayLedgerEntry[]>();
  for (const e of ledger) {
    if (!isChargeTaken(e)) continue;
    if (chargeKeys(e).some((k) => (refunded.get(k) ?? 0) > 0)) continue;
    out.set(e.orderRef, [...(out.get(e.orderRef) ?? []), e]);
  }
  return out;
}

export function evaluateSettledPerOrder(ledger: readonly GatewayLedgerEntry[]): Evidence {
  const orders = new Set(ledger.filter((e) => e.kind === "charge").map((e) => e.orderRef));
  const bad: unknown[] = [];
  for (const [orderRef, charges] of settledByOrder(ledger)) {
    if (charges.length > 1) bad.push({ orderRef, settledCharges: charges.length, attempts: charges.map((c) => c.attemptRef) });
  }
  return evidence("simulator-ledger", "gateway ledger: at most one settled charge per order", orders.size, bad);
}

// Every refund returns a real succeeded charge, at most once, never more than was charged.
export function evaluateRefunds(ledger: readonly GatewayLedgerEntry[]): Evidence {
  const charges = new Map<string, GatewayLedgerEntry>();
  for (const e of ledger) if (isChargeTaken(e)) for (const k of chargeKeys(e)) charges.set(k, e);
  const refunds = ledger.filter(isRefundDone);
  const bad: unknown[] = [];
  for (const [ref, n] of refundedCharges(ledger)) if (n > 1) bad.push({ refundOf: ref, refunds: n, problem: "refunded more than once" });
  for (const r of refunds) {
    const charge = r.refundOf === null ? undefined : charges.get(r.refundOf);
    if (!charge) bad.push({ seq: r.seq, refundOf: r.refundOf, problem: "refund of no succeeded charge" });
    else if (r.amountPaise > charge.amountPaise) bad.push({ seq: r.seq, problem: "refund larger than the charge" });
  }
  return evidence("simulator-ledger", "gateway ledger: each refund returns one real charge, once", refunds.length, bad);
}

// The orders the runner paid: paid ones have exactly one settled charge, unpaid ones none.
export function evaluatePayers(payers: readonly PayerRecord[], ledger: readonly GatewayLedgerEntry[]): Evidence {
  const settled = settledByOrder(ledger);
  const bad: unknown[] = [];
  for (const p of payers) {
    const n = settled.get(p.orderId)?.length ?? 0;
    const want = p.expectPaid ? 1 : 0;
    if (n !== want) bad.push({ candidateId: p.candidateId, orderId: p.orderId, settledCharges: n, expected: want });
  }
  // Each applicant pays once: settled charges are grouped by candidate, and a settled charge on an order the
  // runner never recorded is a violation (a second order for the same applicant would show up here).
  if (payers.length > 0) {
    const owner = new Map(payers.map((p) => [p.orderId, p.candidateId]));
    const perCandidate = new Map<string, number>();
    for (const [orderRef, charges] of settled) {
      const who = owner.get(orderRef);
      if (who === undefined) { bad.push({ orderRef, settledCharges: charges.length, problem: "settled charge on an order the runner did not record" }); continue; }
      perCandidate.set(who, (perCandidate.get(who) ?? 0) + charges.length);
    }
    for (const [candidateId, n] of perCandidate) if (n > 1) bad.push({ candidateId, settledCharges: n, problem: "applicant charged more than once across orders" });
  }
  return evidence("simulator-ledger", "orders the runner paid: exactly one settled charge each (unpaid: none)", payers.length, bad);
}

// The platform recorded every gateway success exactly once (none lost, none counted twice
// because a callback came twice or an hour late), and every refund once.
export function compareSummary(summary: Summary, ledger: readonly GatewayLedgerEntry[], extras: Record<string, unknown>): Evidence {
  const succeeded = ledger.filter(isChargeTaken);
  const refunds = ledger.filter(isRefundDone);
  const sum = (xs: GatewayLedgerEntry[]) => xs.reduce((a, e) => a + e.amountPaise, 0);
  const paidOrders = [...settledByOrder(ledger).keys()].length;
  const bad: unknown[] = [];
  if (summary.charges.count !== succeeded.length) bad.push({ problem: "platform charge count differs from gateway successes", platform: summary.charges.count, gateway: succeeded.length });
  if (summary.charges.amountPaise !== sum(succeeded)) bad.push({ problem: "platform charge total differs", platform: summary.charges.amountPaise, gateway: sum(succeeded) });
  if (summary.refunds.count !== refunds.length) bad.push({ problem: "platform refund count differs", platform: summary.refunds.count, gateway: refunds.length });
  const platformPaid = summary.orders.paid ?? 0;
  if (platformPaid < paidOrders) bad.push({ problem: "orders with a settled charge that the platform does not show as paid", platform: platformPaid, gateway: paidOrders });
  const dup = extras.feePaidOverOne;
  if (Array.isArray(dup)) for (const d of dup) bad.push({ problem: "fee.paid emitted more than once", entry: d });
  return evidence("public-api", "payments /admin/summary agrees with the gateway ledger", succeeded.length + refunds.length, bad);
}

export async function checkInv1(env: CheckEnv): Promise<CheckOutput> {
  let ledger: GatewayLedgerEntry[];
  try {
    ledger = await gatewayLedger(env.sims.gateway);
  } catch (err) {
    return { evidence: [], blockers: [`gateway ledger: ${errorText(err)}`] };
  }
  const out: CheckOutput = {
    evidence: [evaluateSettledPerOrder(ledger), evaluateRefunds(ledger), evaluatePayers(env.world.payers, ledger)],
    blockers: [],
  };
  try {
    const raw = await env.api.payments.summary();
    const extras = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    out.evidence.push(compareSummary(paymentsApi.PaymentsSummarySchema.parse(raw), ledger, extras));
  } catch (err) {
    out.blockers.push(`payments summary: ${errorText(err)}`);
  }
  if (ledger.length === 0 && env.world.payers.length === 0) out.empty = "no payments in the gateway ledger";
  return out;
}

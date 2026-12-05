import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { paymentsApi } from "@ph/contracts";
import { clock, conflict, crashPoint, currentTraceId, logger, notFound } from "@ph/platform";
import { uniqueViolationOf } from "../db/errors.js";
import { orders, paymentAttempts } from "../db/schema.js";
import { checkDelayMs } from "../domain/backoff.js";
import type { Evidence } from "../domain/confirm.js";
import { planPay } from "../domain/pay-rules.js";
import type { GatewayClient, PaymentView } from "../gateway-client.js";
import type { PaymentsConfig } from "../config.js";
import { randomUnit } from "../random.js";
import { businessTimePlus } from "../time.js";
import { confirmAttempt } from "./confirm-attempt.js";
import { settleFromStatus } from "./check-attempt.js";

type PayResponse = paymentsApi.PayResponse;

export interface PayDeps {
  db: NodePgDatabase;
  gateway: GatewayClient;
  config: PaymentsConfig;
}

const RACE_CONSTRAINTS = new Set(["uq_attempts_one_pending", "uq_attempts_order_no"]);

type Claim = { kind: "paid"; attemptId: string } | { kind: "attempt"; attemptId: string; amountPaise: number; orderId: string; fresh: boolean };

async function claimOnce(deps: PayDeps, orderId: string, candidateId: string): Promise<Claim> {
  return deps.db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(and(eq(orders.orderId, orderId), eq(orders.candidateId, candidateId)));
    // Not found and not yours look the same.
    if (!order) throw notFound("ORDER_NOT_FOUND", "not found");
    const attempts = await tx
      .select({ attemptId: paymentAttempts.attemptId, attemptNo: paymentAttempts.attemptNo, status: paymentAttempts.status })
      .from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, orderId))
      .orderBy(asc(paymentAttempts.attemptNo));
    const summaries = attempts.map((a) => ({ ...a, status: a.status as "pending" | "succeeded" | "failed" | "surplus" }));
    if (order.status === "waived") throw conflict("NOTHING_TO_PAY", "this order is waived");
    const plan = planPay(order.status as "created" | "pending" | "paid" | "waived", summaries);
    if (plan.kind === "already_paid") return { kind: "paid", attemptId: order.paidAttemptId ?? order.orderId };
    if (plan.kind === "blocked") throw conflict("ORDER_NOT_PAYABLE", "an earlier attempt is not settled as failed; wait for its confirmation");
    if (plan.kind === "reuse") return { kind: "attempt", attemptId: plan.attemptId, amountPaise: order.amountPaise, orderId, fresh: false };
    const attemptId = randomUUID();
    await tx.insert(paymentAttempts).values({
      attemptId, orderId, attemptNo: plan.attemptNo, status: "pending", amountPaise: order.amountPaise, traceId: currentTraceId(),
      nextCheckAt: businessTimePlus(checkDelayMs(0, deps.config.reconcileBaseMs, deps.config.reconcileMaxMs, randomUnit())),
      createdRealMs: clock.realNow(),
    });
    await tx.update(orders).set({ status: "pending" }).where(and(eq(orders.orderId, orderId), eq(orders.status, "created")));
    return { kind: "attempt", attemptId, amountPaise: order.amountPaise, orderId, fresh: true };
  });
}

/**
 * Concurrent pays race on the partial unique index "one pending attempt per order". The loser's insert fails with that
 * constraint (or the attempt number one); it then reads again and finds the winner's pending attempt, which it reuses.
 */
async function claimAttempt(deps: PayDeps, orderId: string, candidateId: string): Promise<Claim> {
  for (let tries = 0; tries < 5; tries += 1) {
    try {
      return await claimOnce(deps, orderId, candidateId);
    } catch (err) {
      const constraint = uniqueViolationOf(err);
      if (constraint === undefined || !RACE_CONSTRAINTS.has(constraint)) throw err;
    }
  }
  throw new Error("could not claim a payment attempt");
}

function successEvidence(view: PaymentView, source: Evidence["source"]): Evidence {
  return { source, outcome: "succeeded", amountPaise: view.amountPaise, orderRef: view.orderRef, gatewayTxnId: view.gatewayTxnId };
}

async function finish(deps: PayDeps, attemptId: string, view: PaymentView): Promise<PayResponse["status"]> {
  if (view.status === "succeeded") {
    await crashPoint("payments.after_gateway_call");
    await confirmAttempt(deps.db, attemptId, successEvidence(view, "sync_response"));
    return "paid";
  }
  if (view.status === "failed") {
    // A decline in the answer is not trusted on its own: only the status query may mark an attempt failed.
    const verdict = await settleFromStatus(deps, attemptId);
    return verdict === "failed" ? "failed" : verdict === "paid" ? "paid" : "pending";
  }
  return "pending";
}

/** POST /orders/:id/pay. A timeout or any unknown outcome leaves the attempt pending; the reconciler and the callback settle it. */
export async function payOrder(deps: PayDeps, orderId: string, candidateId: string): Promise<PayResponse> {
  const claim = await claimAttempt(deps, orderId, candidateId);
  if (claim.kind === "paid") return { status: "paid", attemptId: claim.attemptId };
  await crashPoint("payments.before_gateway_call");
  const result = await deps.gateway.charge({
    attemptRef: claim.attemptId, orderRef: claim.orderId, amountPaise: claim.amountPaise, callbackUrl: deps.config.callbackUrl,
  });
  if (result.kind !== "ok") {
    logger.warn({ attemptId: claim.attemptId, outcome: result.kind }, "gateway outcome unknown, attempt stays pending");
    return { status: "pending", attemptId: claim.attemptId };
  }
  const status = await finish(deps, claim.attemptId, result.value);
  return { status, attemptId: claim.attemptId };
}

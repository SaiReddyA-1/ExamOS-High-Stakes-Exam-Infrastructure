import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, emit, logger, notFound, type Tx } from "@ph/platform";
import { decideConfirm, type ConfirmState, type Decision, type Evidence } from "../domain/confirm.js";
import { discrepancies, ledger, orders, paymentAttempts, refunds } from "../db/schema.js";

export type ConfirmResult = Decision["kind"];

type DiscrepancySource = "callback" | "status_query";
const discrepancySource = (e: Evidence): DiscrepancySource => (e.source === "callback" ? "callback" : "status_query");

interface Loaded {
  state: ConfirmState;
  order: typeof orders.$inferSelect;
  attempt: typeof paymentAttempts.$inferSelect;
}

/** Locks the order, then the attempt (always in this order, so two confirms of one order wait for each other). */
async function load(tx: Tx, attemptId: string): Promise<Loaded> {
  const [probe] = await tx.select({ orderId: paymentAttempts.orderId }).from(paymentAttempts).where(eq(paymentAttempts.attemptId, attemptId));
  if (!probe) throw notFound("ATTEMPT_NOT_FOUND", "not found");
  const [order] = await tx.select().from(orders).where(eq(orders.orderId, probe.orderId)).for("update");
  const [attempt] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.attemptId, attemptId)).for("update");
  if (!order || !attempt) throw notFound("ATTEMPT_NOT_FOUND", "not found");
  const others = await tx
    .select({ attemptId: paymentAttempts.attemptId })
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, order.orderId), eq(paymentAttempts.status, "succeeded"), ne(paymentAttempts.attemptId, attemptId)));
  const state: ConfirmState = {
    orderId: order.orderId,
    orderStatus: order.status as ConfirmState["orderStatus"],
    orderAmountPaise: order.amountPaise,
    attemptStatus: attempt.status as ConfirmState["attemptStatus"],
    otherSucceededAttempt: others.length > 0,
  };
  return { state, order, attempt };
}

async function recordDiscrepancy(tx: Tx, loaded: Loaded, evidence: Evidence, detail: string): Promise<void> {
  await tx.insert(discrepancies).values({
    id: randomUUID(),
    orderId: loaded.order.orderId,
    attemptId: loaded.attempt.attemptId,
    seen: discrepancySource(evidence),
    claimedStatus: evidence.outcome,
    detail,
    at: clock.now(),
  });
  await emit(tx, "ops.alert", 1, loaded.order.orderId, {
    code: "PAYMENT_DISCREPANCY",
    severity: "warning",
    message: detail,
    context: { orderId: loaded.order.orderId, attemptId: loaded.attempt.attemptId, source: evidence.source },
  });
}

async function applyCharge(tx: Tx, loaded: Loaded, evidence: Evidence): Promise<void> {
  const { order, attempt } = loaded;
  const now = clock.now();
  const flipped = await tx
    .update(paymentAttempts)
    .set({ status: "succeeded", gatewayTxnId: evidence.gatewayTxnId ?? attempt.gatewayTxnId, settledAt: now, nextCheckAt: null })
    .where(and(eq(paymentAttempts.attemptId, attempt.attemptId), inArray(paymentAttempts.status, ["pending", "failed"])))
    .returning({ attemptId: paymentAttempts.attemptId });
  if (flipped.length === 0) return;
  const paid = await tx
    .update(orders)
    .set({ status: "paid", paidAttemptId: attempt.attemptId, paidAt: now })
    .where(and(eq(orders.orderId, order.orderId), inArray(orders.status, ["created", "pending"])))
    .returning({ orderId: orders.orderId });
  if (paid.length === 0) throw new Error("order was not payable although the decision said charge");
  await tx.insert(ledger).values({
    orderId: order.orderId, attemptId: attempt.attemptId, kind: "charge", amountPaise: order.amountPaise, source: evidence.source,
    gatewayRef: evidence.gatewayTxnId ?? attempt.gatewayTxnId,
  });
  // The attempt flipped to succeeded in this transaction only once (unique index), so this event is emitted once.
  if (order.purpose === "exam_fee") {
    await emit(tx, "fee.paid", 1, order.candidateId, {
      candidateId: order.candidateId, orderId: order.orderId, attemptId: attempt.attemptId, amountPaise: order.amountPaise,
      method: "gateway", gatewayTxnId: evidence.gatewayTxnId ?? attempt.gatewayTxnId,
    });
  } else {
    await emit(tx, "objection.fee.paid", 1, order.ref, {
      objectionId: order.ref, candidateId: order.candidateId, orderId: order.orderId, amountPaise: order.amountPaise,
    });
  }
  logger.info({ orderId: order.orderId, attemptId: attempt.attemptId, source: evidence.source }, "payment confirmed");
}

/** The gateway took money for an order that is already settled: keep the record, refund it, tell finance. */
async function applySurplus(tx: Tx, loaded: Loaded, evidence: Evidence): Promise<void> {
  const { order, attempt } = loaded;
  const flipped = await tx
    .update(paymentAttempts)
    .set({ status: "surplus", gatewayTxnId: evidence.gatewayTxnId ?? attempt.gatewayTxnId, settledAt: clock.now(), nextCheckAt: null })
    .where(and(eq(paymentAttempts.attemptId, attempt.attemptId), inArray(paymentAttempts.status, ["pending", "failed"])))
    .returning({ attemptId: paymentAttempts.attemptId });
  if (flipped.length === 0) return;
  await tx.insert(ledger).values({
    orderId: order.orderId, attemptId: attempt.attemptId, kind: "charge", amountPaise: order.amountPaise, source: evidence.source,
    gatewayRef: evidence.gatewayTxnId ?? attempt.gatewayTxnId,
  });
  await tx
    .insert(refunds)
    .values({
      refundId: randomUUID(), surplusAttemptId: attempt.attemptId, orderId: order.orderId, candidateId: order.candidateId,
      amountPaise: order.amountPaise, status: "requested", nextAttemptAt: clock.now(), traceId: attempt.traceId,
    })
    .onConflictDoNothing();
  await recordDiscrepancy(tx, loaded, evidence, "second successful charge for an order that was already paid; refund requested");
}

async function applyFail(tx: Tx, loaded: Loaded): Promise<void> {
  const flipped = await tx
    .update(paymentAttempts)
    .set({ status: "failed", nextCheckAt: null })
    .where(and(eq(paymentAttempts.attemptId, loaded.attempt.attemptId), eq(paymentAttempts.status, "pending")))
    .returning({ attemptId: paymentAttempts.attemptId });
  if (flipped.length === 0) return;
  // The failed attempt was the only one in flight, so the order is payable again.
  await tx.update(orders).set({ status: "created" }).where(and(eq(orders.orderId, loaded.order.orderId), eq(orders.status, "pending")));
  logger.info({ orderId: loaded.order.orderId, attemptId: loaded.attempt.attemptId }, "attempt failed, order payable again");
}

async function applyRequery(tx: Tx, loaded: Loaded): Promise<void> {
  await tx
    .update(paymentAttempts)
    .set({ nextCheckAt: clock.now() })
    .where(and(eq(paymentAttempts.attemptId, loaded.attempt.attemptId), eq(paymentAttempts.status, "pending")));
}

/**
 * The only place an attempt becomes succeeded, failed or surplus. The answer of the gateway call, a callback and the
 * status query all end here, so a duplicate, a late arrival or a lost race changes nothing a second time.
 */
export async function confirmAttemptIn(tx: Tx, attemptId: string, evidence: Evidence): Promise<ConfirmResult> {
  const loaded = await load(tx, attemptId);
  const decision = decideConfirm(loaded.state, evidence);
  switch (decision.kind) {
    case "charge":
      await applyCharge(tx, loaded, evidence);
      break;
    case "surplus":
      await applySurplus(tx, loaded, evidence);
      break;
    case "fail":
      await applyFail(tx, loaded);
      break;
    case "requery":
      await applyRequery(tx, loaded);
      break;
    case "reject":
      await recordDiscrepancy(tx, loaded, evidence, `gateway evidence does not match the stored ${decision.reason}`);
      break;
    case "contradiction":
      await recordDiscrepancy(tx, loaded, evidence, "gateway claims failure for an attempt that already succeeded; success kept");
      break;
    case "already":
    case "nothing":
      break;
  }
  return decision.kind;
}

export async function confirmAttempt(db: NodePgDatabase, attemptId: string, evidence: Evidence): Promise<ConfirmResult> {
  return db.transaction((tx) => confirmAttemptIn(tx, attemptId, evidence));
}


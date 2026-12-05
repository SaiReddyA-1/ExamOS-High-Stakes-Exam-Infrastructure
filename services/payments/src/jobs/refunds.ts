import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { clock, emit, every, logger, withTrace } from "@ph/platform";
import { checkDelayMs } from "../domain/backoff.js";
import { ledger, paymentAttempts, refunds } from "../db/schema.js";
import { randomUnit } from "../random.js";
import { businessTimePlus } from "../time.js";
import type { CheckDeps } from "../usecases/check-attempt.js";

const BATCH = 25;
const CLAIM_MS = 30_000;
const REFUND_RETRY_BASE_MS = 30_000;
const REFUND_RETRY_MAX_MS = 15 * 60_000;

type Due = { refundId: string; traceId: string };

async function claimDue(deps: CheckDeps): Promise<Due[]> {
  return deps.db.transaction(async (tx) => {
    const due = await tx
      .select({ refundId: refunds.refundId, traceId: refunds.traceId })
      .from(refunds)
      .where(and(inArray(refunds.status, ["requested", "sent"]), lte(refunds.nextAttemptAt, clock.now())))
      .orderBy(asc(refunds.nextAttemptAt))
      .limit(BATCH)
      .for("update", { skipLocked: true });
    for (const row of due) {
      await tx.update(refunds).set({ nextAttemptAt: businessTimePlus(CLAIM_MS) }).where(eq(refunds.refundId, row.refundId));
    }
    return due;
  });
}

async function sendOne(deps: CheckDeps, refundId: string): Promise<void> {
  const [refund] = await deps.db.select().from(refunds).where(eq(refunds.refundId, refundId));
  if (!refund || refund.status === "completed") return;
  // The surplus attempt is the charge being returned; an objection refund (a later package) names the order's paid attempt.
  const attemptId = refund.surplusAttemptId ?? (await paidAttemptOf(deps, refund.orderId));
  if (attemptId === undefined) return;
  // The refund id is the gateway's idempotency key: asking again after a timeout never refunds twice.
  const result = await deps.gateway.refund({ refundRef: refund.refundId, attemptRef: attemptId, amountPaise: refund.amountPaise });
  if (result.kind !== "ok") {
    const delay = checkDelayMs(refund.attempts, REFUND_RETRY_BASE_MS, REFUND_RETRY_MAX_MS, randomUnit());
    await deps.db
      .update(refunds)
      .set({ status: "sent", attempts: sql`${refunds.attempts} + 1`, nextAttemptAt: businessTimePlus(delay) })
      .where(and(eq(refunds.refundId, refundId), inArray(refunds.status, ["requested", "sent"])));
    logger.warn({ refundId, outcome: result.kind }, "refund not confirmed yet, will ask again");
    return;
  }
  await deps.db.transaction(async (tx) => {
    const done = await tx
      .update(refunds)
      .set({ status: "completed", gatewayRefundId: result.value.gatewayRefundId, completedAt: clock.now(), nextAttemptAt: null })
      .where(and(eq(refunds.refundId, refundId), inArray(refunds.status, ["requested", "sent"])))
      .returning();
    const row = done[0];
    if (!row) return;
    await tx.insert(ledger).values({
      orderId: row.orderId, refundId: row.refundId, kind: "refund", amountPaise: row.amountPaise, source: "system", gatewayRef: row.gatewayRefundId,
    });
    await emit(tx, "refund.completed", 1, row.candidateId, {
      refundId: row.refundId, objectionId: row.objectionId, candidateId: row.candidateId, amountPaise: row.amountPaise,
      gatewayRefundId: result.value.gatewayRefundId,
    });
  });
}

async function paidAttemptOf(deps: CheckDeps, orderId: string): Promise<string | undefined> {
  const [row] = await deps.db
    .select({ attemptId: paymentAttempts.attemptId })
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, orderId), eq(paymentAttempts.status, "succeeded")));
  return row?.attemptId;
}

export async function sendRefundsOnce(deps: CheckDeps): Promise<number> {
  const due = await claimDue(deps);
  for (const row of due) {
    await withTrace(row.traceId, () => sendOne(deps, row.refundId)).catch((err: unknown) => {
      logger.warn({ refundId: row.refundId, err: err instanceof Error ? err.name : "unknown" }, "refund send failed");
    });
  }
  return due.length;
}

export function startRefundSender(deps: CheckDeps): void {
  every("payments.refunds", deps.config.reconcileIntervalMs, async () => {
    await sendRefundsOnce(deps);
  });
}

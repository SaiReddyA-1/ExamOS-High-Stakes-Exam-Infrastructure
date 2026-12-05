import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, logger } from "@ph/platform";
import { checkDelayMs } from "../domain/backoff.js";
import { notFoundMeansFailed } from "../domain/pay-rules.js";
import type { Evidence } from "../domain/confirm.js";
import type { GatewayClient, PaymentView } from "../gateway-client.js";
import type { PaymentsConfig } from "../config.js";
import { paymentAttempts } from "../db/schema.js";
import { randomUnit } from "../random.js";
import { businessTimePlus } from "../time.js";
import { confirmAttempt } from "./confirm-attempt.js";

export interface CheckDeps {
  db: NodePgDatabase;
  gateway: GatewayClient;
  config: PaymentsConfig;
}

export type Verdict = "paid" | "failed" | "pending";

const fromView = (view: PaymentView, outcome: "succeeded" | "failed"): Evidence => ({
  source: "status_query", outcome, amountPaise: view.amountPaise, orderRef: view.orderRef, gatewayTxnId: view.gatewayTxnId,
});

const claimedFailure: Evidence = { source: "status_query", outcome: "failed", amountPaise: null, orderRef: null, gatewayTxnId: null };

/** Schedules the next status query of a still-pending attempt: 2, 4, 8 ... minutes of business time, with jitter. */
async function scheduleNextCheck(deps: CheckDeps, attemptId: string, checksSoFar: number): Promise<void> {
  const delay = checkDelayMs(checksSoFar, deps.config.reconcileBaseMs, deps.config.reconcileMaxMs, randomUnit());
  await deps.db
    .update(paymentAttempts)
    .set({ nextCheckAt: businessTimePlus(delay), checkAttempts: sql`${paymentAttempts.checkAttempts} + 1` })
    .where(and(eq(paymentAttempts.attemptId, attemptId), eq(paymentAttempts.status, "pending")));
}

async function verdictOf(db: NodePgDatabase, attemptId: string): Promise<Verdict> {
  const [row] = await db.select({ status: paymentAttempts.status }).from(paymentAttempts).where(eq(paymentAttempts.attemptId, attemptId));
  if (row?.status === "succeeded" || row?.status === "surplus") return "paid";
  return row?.status === "failed" ? "failed" : "pending";
}

async function noteNotFound(deps: CheckDeps, attemptId: string): Promise<boolean> {
  const [row] = await deps.db
    .update(paymentAttempts)
    .set({ notFoundChecks: sql`${paymentAttempts.notFoundChecks} + 1` })
    .where(and(eq(paymentAttempts.attemptId, attemptId), eq(paymentAttempts.status, "pending")))
    .returning({ notFoundChecks: paymentAttempts.notFoundChecks, createdRealMs: paymentAttempts.createdRealMs });
  if (!row) return false;
  return notFoundMeansFailed(row.notFoundChecks, clock.realNow() - row.createdRealMs, deps.config.notFoundMinChecks, deps.config.gatewayTimeoutMs);
}

/**
 * Asks the gateway what happened to an attempt and feeds the answer to the one confirm path. Used by the pay route (after a
 * decline), and by the reconciler. Unknown answers and timeouts change nothing and schedule a later check.
 */
export async function settleFromStatus(deps: CheckDeps, attemptId: string): Promise<Verdict> {
  const [attempt] = await deps.db.select().from(paymentAttempts).where(eq(paymentAttempts.attemptId, attemptId));
  if (!attempt) return "pending";
  if (attempt.status !== "pending") return verdictOf(deps.db, attemptId);
  const result = await deps.gateway.status(attemptId);
  if (result.kind === "ok" && result.value.status === "succeeded") await confirmAttempt(deps.db, attemptId, fromView(result.value, "succeeded"));
  else if (result.kind === "ok" && result.value.status === "failed") await confirmAttempt(deps.db, attemptId, fromView(result.value, "failed"));
  else if (result.kind === "not_found" && (await noteNotFound(deps, attemptId))) await confirmAttempt(deps.db, attemptId, claimedFailure);
  else logger.info({ attemptId, outcome: result.kind === "ok" ? result.value.status : result.kind }, "status query did not settle the attempt");
  const verdict = await verdictOf(deps.db, attemptId);
  if (verdict === "pending") await scheduleNextCheck(deps, attemptId, attempt.checkAttempts);
  return verdict;
}

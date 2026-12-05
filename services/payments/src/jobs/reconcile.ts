import { and, asc, eq, lte } from "drizzle-orm";
import { clock, every, logger, withTrace } from "@ph/platform";
import { paymentAttempts } from "../db/schema.js";
import { businessTimePlus } from "../time.js";
import { settleFromStatus, type CheckDeps } from "../usecases/check-attempt.js";

const BATCH = 25;
// A claimed attempt is left alone for this long (business time) so a second process does not ask at the same moment.
const CLAIM_MS = 30_000;

async function claimDue(deps: CheckDeps): Promise<{ attemptId: string; traceId: string }[]> {
  return deps.db.transaction(async (tx) => {
    const due = await tx
      .select({ attemptId: paymentAttempts.attemptId, traceId: paymentAttempts.traceId })
      .from(paymentAttempts)
      .where(and(eq(paymentAttempts.status, "pending"), lte(paymentAttempts.nextCheckAt, clock.now())))
      .orderBy(asc(paymentAttempts.nextCheckAt))
      .limit(BATCH)
      .for("update", { skipLocked: true });
    for (const row of due) {
      await tx.update(paymentAttempts).set({ nextCheckAt: businessTimePlus(CLAIM_MS) }).where(eq(paymentAttempts.attemptId, row.attemptId));
    }
    return due;
  });
}

/** One pass: ask the gateway about every pending attempt whose check is due. Each row runs inside the trace of the request that created it. */
export async function reconcileOnce(deps: CheckDeps): Promise<number> {
  const due = await claimDue(deps);
  for (const row of due) {
    await withTrace(row.traceId, () => settleFromStatus(deps, row.attemptId)).catch((err: unknown) => {
      logger.warn({ attemptId: row.attemptId, err: err instanceof Error ? err.name : "unknown" }, "reconcile of one attempt failed");
    });
  }
  return due.length;
}

export function startReconciler(deps: CheckDeps): void {
  every("payments.reconcile", deps.config.reconcileIntervalMs, async () => {
    await reconcileOnce(deps);
  });
}

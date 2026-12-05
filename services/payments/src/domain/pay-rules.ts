// Rules for POST /orders/:id/pay (B5, C15), as plain functions so they can be tested without a database.

export interface AttemptSummary {
  attemptId: string;
  attemptNo: number;
  status: "pending" | "succeeded" | "failed" | "surplus";
}

export type PayPlan =
  | { kind: "already_paid" }
  | { kind: "reuse"; attemptId: string }
  | { kind: "new_attempt"; attemptNo: number }
  /** an earlier attempt is neither pending nor failed: it succeeded or is surplus, so the order should be paid already */
  | { kind: "blocked" };

/**
 * A paid order calls nothing. A pending attempt is reused (the gateway is idempotent on it). A new attempt exists
 * only when every earlier attempt is `failed`, and `failed` is only ever set from the gateway's status query, never from a timeout.
 */
export function planPay(orderStatus: "created" | "pending" | "paid" | "waived", attempts: AttemptSummary[]): PayPlan {
  if (orderStatus === "paid" || orderStatus === "waived") return { kind: "already_paid" };
  const pending = attempts.find((a) => a.status === "pending");
  if (pending) return { kind: "reuse", attemptId: pending.attemptId };
  if (attempts.some((a) => a.status !== "failed")) return { kind: "blocked" };
  const last = attempts.reduce((max, a) => Math.max(max, a.attemptNo), 0);
  return { kind: "new_attempt", attemptNo: last + 1 };
}

/**
 * "Not found" at the gateway means the call never arrived or the gateway forgot it. It marks the attempt failed only after
 * at least `minChecks` such answers and once the attempt is older than twice the call timeout in real time.
 */
export function notFoundMeansFailed(notFoundChecks: number, ageRealMs: number, minChecks: number, callTimeoutMs: number): boolean {
  return notFoundChecks >= minChecks && ageRealMs > 2 * callTimeoutMs;
}

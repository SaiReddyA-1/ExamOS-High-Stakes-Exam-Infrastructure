// The one decision function behind every way a payment can become known: the answer of the gateway call,
// a callback, the status query. It has no database and no clock, so every order of arrival can be tested.

export type EvidenceSource = "sync_response" | "callback" | "status_query";

export interface Evidence {
  source: EvidenceSource;
  outcome: "succeeded" | "failed";
  /** what the gateway says the amount and order are; null when the source does not carry them */
  amountPaise: number | null;
  orderRef: string | null;
  gatewayTxnId: string | null;
}

export type AttemptStatus = "pending" | "succeeded" | "failed" | "surplus";
export type OrderStatus = "created" | "pending" | "paid" | "waived";

export interface ConfirmState {
  orderId: string;
  orderStatus: OrderStatus;
  orderAmountPaise: number;
  attemptStatus: AttemptStatus;
  /** another attempt of the same order that already succeeded, if any */
  otherSucceededAttempt: boolean;
}

export type Decision =
  /** the attempt succeeds, the order becomes paid, one ledger charge, one event */
  | { kind: "charge" }
  /** this attempt already succeeded (a duplicate callback, a late status answer): nothing to do */
  | { kind: "already" }
  /** the gateway took money for an order that is already settled: record, refund, alert */
  | { kind: "surplus" }
  /** the status query says the attempt failed: the order can be paid again */
  | { kind: "fail" }
  /** a failure was claimed by something other than the status query: ask the gateway, change nothing now */
  | { kind: "requery" }
  /** the evidence does not match what we stored (wrong amount or order): keep the state, record a discrepancy */
  | { kind: "reject"; reason: "amount" | "order" }
  /** a failure claim for an attempt that already succeeded: success is sticky, record a discrepancy */
  | { kind: "contradiction" }
  | { kind: "nothing" };

function decideSuccess(state: ConfirmState, evidence: Evidence): Decision {
  if (evidence.orderRef !== null && evidence.orderRef !== state.orderId) return { kind: "reject", reason: "order" };
  if (evidence.amountPaise !== null && evidence.amountPaise !== state.orderAmountPaise) return { kind: "reject", reason: "amount" };
  if (state.attemptStatus === "succeeded" || state.attemptStatus === "surplus") return { kind: "already" };
  if (state.otherSucceededAttempt || state.orderStatus === "paid" || state.orderStatus === "waived") return { kind: "surplus" };
  // pending, or failed earlier: a late success is honoured (C5, success is sticky)
  return { kind: "charge" };
}

function decideFailure(state: ConfirmState, evidence: Evidence): Decision {
  if (evidence.source !== "status_query") return { kind: "requery" };
  if (state.attemptStatus === "succeeded" || state.attemptStatus === "surplus") return { kind: "contradiction" };
  if (state.attemptStatus === "failed") return { kind: "nothing" };
  return { kind: "fail" };
}

export function decideConfirm(state: ConfirmState, evidence: Evidence): Decision {
  return evidence.outcome === "succeeded" ? decideSuccess(state, evidence) : decideFailure(state, evidence);
}

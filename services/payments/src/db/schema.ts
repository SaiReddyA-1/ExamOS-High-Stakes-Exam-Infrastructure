import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export { inboxTable, outboxTable } from "@ph/platform";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const orders = pgTable(
  "orders",
  {
    orderId: uuid("order_id").primaryKey(),
    purpose: text("purpose").notNull(),
    // The candidate id for an exam fee, the objection id for an objection fee.
    ref: text("ref").notNull(),
    candidateId: text("candidate_id").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    status: text("status").notNull(),
    paidAttemptId: uuid("paid_attempt_id"),
    paidAt: at("paid_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    // INV1: one exam fee order per candidate, one fee order per objection.
    uniqueIndex("uq_orders_purpose_ref").on(t.purpose, t.ref),
    check("ck_orders_purpose", sql`${t.purpose} in ('exam_fee', 'objection_fee')`),
    check("ck_orders_status", sql`${t.status} in ('created', 'pending', 'paid', 'waived')`),
    check("ck_orders_amount", sql`${t.amountPaise} >= 0`),
    index("ix_orders_candidate").on(t.candidateId),
  ],
);

export const paymentAttempts = pgTable(
  "payment_attempts",
  {
    // The attempt id is the idempotency key sent to the gateway.
    attemptId: uuid("attempt_id").primaryKey(),
    orderId: uuid("order_id").notNull(),
    attemptNo: integer("attempt_no").notNull(),
    status: text("status").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    gatewayTxnId: text("gateway_txn_id"),
    // The trace of the request that created the attempt, so a late confirmation shows up in the applicant's trace.
    traceId: text("trace_id").notNull(),
    // Business time: the next status query is due when clock.now() reaches it.
    nextCheckAt: at("next_check_at"),
    checkAttempts: integer("check_attempts").notNull().default(0),
    notFoundChecks: integer("not_found_checks").notNull().default(0),
    // Technical time (clock.realNow) at creation, for the "older than twice the call timeout" rule.
    createdRealMs: bigint("created_real_ms", { mode: "number" }).notNull(),
    settledAt: at("settled_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "fk_attempts_order", columns: [t.orderId], foreignColumns: [orders.orderId] }),
    uniqueIndex("uq_attempts_order_no").on(t.orderId, t.attemptNo),
    // INV1: one attempt in flight per order, and at most one settled charge per order.
    uniqueIndex("uq_attempts_one_pending").on(t.orderId).where(sql`status = 'pending'`),
    uniqueIndex("uq_attempts_one_succeeded").on(t.orderId).where(sql`status = 'succeeded'`),
    uniqueIndex("uq_attempts_gateway_txn").on(t.gatewayTxnId).where(sql`gateway_txn_id is not null`),
    index("ix_attempts_due").on(t.nextCheckAt).where(sql`status = 'pending'`),
    check("ck_attempts_status", sql`${t.status} in ('pending', 'succeeded', 'failed', 'surplus')`),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    refundId: uuid("refund_id").primaryKey(),
    objectionId: text("objection_id"),
    surplusAttemptId: uuid("surplus_attempt_id"),
    orderId: uuid("order_id").notNull(),
    candidateId: text("candidate_id").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    status: text("status").notNull(),
    gatewayRefundId: text("gateway_refund_id"),
    nextAttemptAt: at("next_attempt_at"),
    attempts: integer("attempts").notNull().default(0),
    traceId: text("trace_id").notNull(),
    completedAt: at("completed_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "fk_refunds_order", columns: [t.orderId], foreignColumns: [orders.orderId] }),
    // INV1: an objection is refunded once, and so is a surplus charge.
    uniqueIndex("uq_refunds_objection").on(t.objectionId).where(sql`objection_id is not null`),
    uniqueIndex("uq_refunds_surplus_attempt").on(t.surplusAttemptId).where(sql`surplus_attempt_id is not null`),
    check("ck_refunds_one_target", sql`(${t.objectionId} is null) <> (${t.surplusAttemptId} is null)`),
    check("ck_refunds_status", sql`${t.status} in ('requested', 'sent', 'completed')`),
  ],
);

export const ledger = pgTable(
  "ledger",
  {
    entryId: bigserial("entry_id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id").notNull(),
    attemptId: uuid("attempt_id"),
    refundId: uuid("refund_id"),
    kind: text("kind").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    source: text("source").notNull(),
    gatewayRef: text("gateway_ref"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    // INV1: one ledger entry per settled charge, per refund and per waiver.
    uniqueIndex("uq_ledger_charge_attempt").on(t.attemptId).where(sql`kind = 'charge'`),
    uniqueIndex("uq_ledger_refund").on(t.refundId).where(sql`kind = 'refund'`),
    uniqueIndex("uq_ledger_waiver_order").on(t.orderId).where(sql`kind = 'waiver'`),
    check("ck_ledger_kind", sql`${t.kind} in ('charge', 'refund', 'waiver')`),
    check("ck_ledger_source", sql`${t.source} in ('callback', 'status_query', 'sync_response', 'system')`),
  ],
);

export const callbacks = pgTable("callbacks", {
  // The gateway's event id: the same callback sent twice is one row.
  callbackId: text("callback_id").primaryKey(),
  orderId: uuid("order_id").notNull(),
  attemptId: uuid("attempt_id").notNull(),
  payload: jsonb("payload").notNull(),
  receivedAt: at("received_at").notNull().defaultNow(),
});

export const discrepancies = pgTable(
  "discrepancies",
  {
    id: uuid("id").primaryKey(),
    orderId: uuid("order_id").notNull(),
    attemptId: uuid("attempt_id"),
    seen: text("seen").notNull(),
    claimedStatus: text("claimed_status").notNull(),
    detail: text("detail").notNull(),
    at: at("at").notNull(),
    resolved: boolean("resolved").notNull().default(false),
  },
  (t) => [check("ck_discrepancies_seen", sql`${t.seen} in ('callback', 'status_query')`)],
);

import { sql } from "drizzle-orm";
import { bigserial, boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// The bus tables every service owns. Re-exported so drizzle-kit puts them in this service's migrations.
export { inboxTable, outboxTable } from "@ph/platform";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/** Where to reach a candidate: a projection of application.confirmed. The only place a phone number is stored. */
export const contacts = pgTable("contacts", {
  candidateId: text("candidate_id").primaryKey(),
  phone: text("phone").notNull(),
  whatsappOptIn: boolean("whatsapp_opt_in").notNull(),
});

/** An approved revision waiting for its publish minute. Planning turns it into notifications once the business clock reaches it. */
export const revisionPlans = pgTable(
  "revision_plans",
  {
    revisionNo: integer("revision_no").primaryKey(),
    kind: text("kind").notNull(),
    publishAt: ts("publish_at").notNull(),
    snapshotKey: text("snapshot_key").notNull(),
    snapshotSha256: text("snapshot_sha256").notNull(),
    snapshotCount: integer("snapshot_count").notNull(),
    status: text("status").notNull().default("waiting"),
    /** real time of the last progress of the process planning it; a stale claim can be taken over */
    claimedAt: ts("claimed_at"),
    plannedAt: ts("planned_at"),
    error: text("error"),
  },
  (t) => [
    check("ck_revision_plans_kind", sql`${t.kind} in ('provisional', 'final', 'correction')`),
    check("ck_revision_plans_status", sql`${t.status} in ('waiting', 'planning', 'planned', 'failed')`),
  ],
);

/** One message subject for one candidate. Unique per (candidate, kind, ref): a replayed event or a re-planned revision adds nothing. */
export const notifications = pgTable(
  "notifications",
  {
    notificationId: uuid("notification_id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    candidateId: text("candidate_id").notNull(),
    kind: text("kind").notNull(),
    /** the revision number, or the admit card id for a reissue */
    ref: text("ref").notNull(),
    priority: integer("priority").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_notifications_subject").on(t.candidateId, t.kind, t.ref),
    uniqueIndex("uq_notifications_seq").on(t.seq),
    index("ix_notifications_candidate").on(t.candidateId),
    check("ck_notifications_kind", sql`${t.kind} in ('result', 'result_corrected', 'admit_card_reissued')`),
  ],
);

/**
 * One send attempt series on one channel. `client_ref` (the delivery id) is what the vendor is asked about after a crash.
 * Business times (accepted_at, confirm_by, delivered_at) follow the injectable clock; real times (sending_at, next_poll_at, enqueued_at) never do.
 */
export const deliveries = pgTable(
  "deliveries",
  {
    deliveryId: uuid("delivery_id").primaryKey(),
    notificationId: uuid("notification_id").notNull().references(() => notifications.notificationId),
    channel: text("channel").notNull(),
    status: text("status").notNull().default("queued"),
    clientRef: text("client_ref").notNull(),
    priority: integer("priority").notNull(),
    attempts: integer("attempts").notNull().default(0),
    sendingAt: ts("sending_at"),
    acceptedAt: ts("accepted_at"),
    confirmBy: ts("confirm_by"),
    deliveredAt: ts("delivered_at"),
    nextPollAt: ts("next_poll_at"),
    enqueuedAt: ts("enqueued_at").notNull().defaultNow(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_deliveries_channel").on(t.notificationId, t.channel),
    uniqueIndex("uq_deliveries_client_ref").on(t.clientRef),
    index("ix_deliveries_due").on(t.confirmBy).where(sql`${t.status} = 'accepted'`),
    index("ix_deliveries_open").on(t.status).where(sql`${t.status} in ('queued', 'sending')`),
    check("ck_deliveries_channel", sql`${t.channel} in ('sms', 'whatsapp')`),
    check("ck_deliveries_status", sql`${t.status} in ('queued', 'sending', 'accepted', 'delivered', 'unconfirmed', 'failed')`),
  ],
);

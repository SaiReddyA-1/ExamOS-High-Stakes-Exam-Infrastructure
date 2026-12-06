import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// The bus tables every service owns. Re-exported so drizzle-kit puts them in this service's migrations.
export { inboxTable, outboxTable } from "@ph/platform";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/** Every envelope this service consumed, with its payload. The source of a rebuild; `seq` is arrival order. */
export const eventLog = pgTable(
  "event_log",
  {
    eventId: uuid("event_id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    version: integer("version").notNull(),
    type: text("type").notNull(),
    occurredAt: ts("occurred_at").notNull(),
    envelope: jsonb("envelope").notNull(),
    applied: boolean("applied").notNull().default(false),
  },
  (t) => [uniqueIndex("uq_event_log_seq").on(t.seq), index("ix_event_log_type").on(t.type)],
);

/** Who may look up what: a keyed hash of the date of birth (never the date), and the masked name and phone for helpdesk. */
export const candidates = pgTable("candidates", {
  candidateId: text("candidate_id").primaryKey(),
  dobHash: text("dob_hash").notNull(),
  maskedName: text("masked_name").notNull(),
  maskedPhone: text("masked_phone").notNull(),
});

export const revisions = pgTable(
  "revisions",
  {
    revisionNo: integer("revision_no").primaryKey(),
    kind: text("kind").notNull(),
    reason: text("reason").notNull(),
    publishAt: ts("publish_at").notNull(),
    keyVersions: jsonb("key_versions").notNull(),
    normalisationVersion: integer("normalisation_version"),
    supersedes: integer("supersedes"),
    snapshotKey: text("snapshot_key").notNull(),
    snapshotSha256: text("snapshot_sha256").notNull(),
    entryCount: integer("entry_count").notNull(),
    loaded: boolean("loaded").notNull().default(false),
  },
  (t) => [check("ck_revisions_kind", sql`${t.kind} in ('provisional', 'final', 'correction')`)],
);

/** One immutable row per (revision, candidate): there is no update path. `body` is { entry, explanation } only. */
export const resultEntries = pgTable(
  "result_entries",
  {
    revisionNo: integer("revision_no").notNull(),
    candidateId: text("candidate_id").notNull(),
    body: jsonb("body").notNull(),
  },
  (t) => [primaryKey({ name: "pk_result_entries", columns: [t.revisionNo, t.candidateId] })],
);

/** One row per admit card. qr_token is null only when the invalidation arrived before the issue event. */
export const cards = pgTable(
  "cards",
  {
    cardId: text("card_id").primaryKey(),
    candidateId: text("candidate_id").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull(),
    qrToken: text("qr_token"),
    objectKey: text("object_key"),
    centreId: text("centre_id"),
    centreName: text("centre_name"),
    shiftId: text("shift_id"),
    seatNo: integer("seat_no"),
    maskedName: text("masked_name"),
    issuedAt: ts("issued_at"),
    invalidatedAt: ts("invalidated_at"),
    reason: text("reason"),
  },
  (t) => [
    check("ck_cards_status", sql`${t.status} in ('valid', 'superseded', 'withdrawn')`),
    uniqueIndex("uq_cards_qr_token").on(t.qrToken),
    index("ix_cards_candidate").on(t.candidateId, t.version),
  ],
);

export const cardRuns = pgTable("card_runs", {
  runId: text("run_id").primaryKey(),
  total: integer("total").notNull(),
  startedAt: ts("started_at").notNull(),
});

/** Facts about a candidate, in time order. Result lines are never stored here (publish gate); they are joined at read time. */
export const timeline = pgTable(
  "timeline",
  {
    eventId: uuid("event_id").primaryKey(),
    candidateId: text("candidate_id").notNull(),
    occurredAt: ts("occurred_at").notNull(),
    type: text("type").notNull(),
    summary: jsonb("summary").notNull(),
    traceId: text("trace_id").notNull(),
  },
  (t) => [index("ix_timeline_candidate").on(t.candidateId, t.occurredAt)],
);

/** Which candidate a sheet belongs to, so sheet events that carry only a sheet id can reach the timeline. */
export const sheetOwners = pgTable("sheet_owners", {
  sheetId: text("sheet_id").primaryKey(),
  candidateId: text("candidate_id").notNull(),
});

export const deptSelections = pgTable(
  "dept_selections",
  {
    revisionNo: integer("revision_no").notNull(),
    departmentId: text("department_id").notNull(),
    candidateId: text("candidate_id").notNull(),
    postCode: text("post_code").notNull(),
    rank: integer("rank").notNull(),
  },
  (t) => [primaryKey({ name: "pk_dept_selections", columns: [t.revisionNo, t.departmentId, t.candidateId] })],
);

export const deptChanges = pgTable(
  "dept_changes",
  {
    departmentId: text("department_id").notNull(),
    seq: integer("seq").notNull(),
    revisionNo: integer("revision_no").notNull(),
    publishAt: ts("publish_at").notNull(),
    body: jsonb("body").notNull(),
  },
  (t) => [primaryKey({ name: "pk_dept_changes", columns: [t.departmentId, t.seq] })],
);

export const alerts = pgTable(
  "alerts",
  {
    eventId: uuid("event_id").primaryKey(),
    code: text("code").notNull(),
    severity: text("severity").notNull(),
    message: text("message").notNull(),
    context: jsonb("context").notNull(),
    occurredAt: ts("occurred_at").notNull(),
    acknowledged: boolean("acknowledged").notNull().default(false),
  },
  (t) => [index("ix_alerts_time").on(t.occurredAt)],
);

export const accessLog = pgTable("access_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  staffUser: text("staff_user").notNull(),
  role: text("role").notNull(),
  candidateId: text("candidate_id").notNull(),
  at: ts("at").notNull(),
});

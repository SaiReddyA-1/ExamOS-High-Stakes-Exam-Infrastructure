import { sql } from "drizzle-orm";
import {
  char, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

export { outboxTable, inboxTable } from "@ph/platform";

export const SHEET_STATUSES = [
  "stored", "read", "awaiting_attendance", "released", "in_review", "quarantined", "flagged_absent", "conflict", "void",
] as const;

/** A batch is the manifest a hub declared. (hub_id, batch_ref) is its natural key: creating it twice is the same batch. */
export const batches = pgTable(
  "batches",
  {
    batchId: uuid("batch_id").primaryKey(),
    hubId: text("hub_id").notNull(),
    batchRef: text("batch_ref").notNull(),
    shiftId: text("shift_id").notNull(),
    expected: integer("expected").notNull(),
    status: text("status").notNull().default("open"),
    manifestHash: text("manifest_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_batches_hub_ref").on(t.hubId, t.batchRef),
    check("ck_batches_status", sql`${t.status} in ('open', 'complete')`),
    index("ix_batches_shift_status").on(t.shiftId, t.status),
  ],
);

/** The expected set. A row moves missing to stored once, by compare-and-set. */
export const manifestEntries = pgTable(
  "manifest_entries",
  {
    batchId: uuid("batch_id").notNull().references(() => batches.batchId),
    sheetRef: text("sheet_ref").notNull(),
    sha256: char("sha256", { length: 64 }).notNull(),
    size: integer("size").notNull(),
    status: text("status").notNull().default("missing"),
    sheetId: uuid("sheet_id"),
    rejectReason: text("reject_reason"),
  },
  (t) => [
    primaryKey({ name: "pk_manifest_entries", columns: [t.batchId, t.sheetRef] }),
    check("ck_manifest_entries_status", sql`${t.status} in ('missing', 'stored', 'rejected')`),
    index("ix_manifest_entries_sheet").on(t.sheetId),
    index("ix_manifest_entries_missing").on(t.batchId).where(sql`status = 'missing'`),
  ],
);

/** One row per distinct image (sha256 is unique: the same bytes are stored once, whatever batch carries them). */
export const sheets = pgTable(
  "sheets",
  {
    sheetId: uuid("sheet_id").primaryKey(),
    sha256: char("sha256", { length: 64 }).notNull(),
    objectKey: text("object_key").notNull(),
    size: integer("size").notNull(),
    candidateId: text("candidate_id"),
    shiftId: text("shift_id").notNull(),
    firstBatchId: uuid("first_batch_id").notNull(),
    firstSheetRef: text("first_sheet_ref").notNull(),
    status: text("status").notNull().default("stored"),
    readVersion: integer("read_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_sheets_sha256").on(t.sha256),
    // INV4: at most one scoreable sheet per candidate. A second image goes to review as a conflict.
    uniqueIndex("uq_sheets_candidate_scoreable").on(t.candidateId).where(sql`status in ('read', 'awaiting_attendance', 'released')`),
    check(
      "ck_sheets_status",
      sql`${t.status} in ('stored', 'read', 'awaiting_attendance', 'released', 'in_review', 'quarantined', 'flagged_absent', 'conflict', 'void')`,
    ),
    index("ix_sheets_shift_status").on(t.shiftId, t.status),
    index("ix_sheets_candidate").on(t.candidateId),
    index("ix_sheets_stored").on(t.createdAt).where(sql`status = 'stored'`),
  ],
);

export const readings = pgTable(
  "readings",
  {
    sheetId: uuid("sheet_id").notNull().references(() => sheets.sheetId),
    readVersion: integer("read_version").notNull(),
    source: text("source").notNull(),
    answers: char("answers", { length: 150 }).notNull(),
    reviewer: text("reviewer"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "pk_readings", columns: [t.sheetId, t.readVersion] }),
    check("ck_readings_source", sql`${t.source} in ('machine', 'manual')`),
  ],
);

export const reviewItems = pgTable(
  "review_items",
  {
    sheetId: uuid("sheet_id").primaryKey().references(() => sheets.sheetId),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("open"),
    partial: text("partial"),
    lowConfidence: jsonb("low_confidence").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    resolvedBy: text("resolved_by"),
    resolution: text("resolution"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("ck_review_items_reason", sql`${t.reason} in ('unreadable', 'conflict')`),
    check("ck_review_items_status", sql`${t.status} in ('open', 'resolved')`),
    index("ix_review_items_open").on(t.createdAt).where(sql`status = 'open'`),
  ],
);

/** Latest device time wins: a row changes only when the incoming recorded_at is later. */
export const attendance = pgTable(
  "attendance",
  {
    candidateId: text("candidate_id").primaryKey(),
    shiftId: text("shift_id").notNull(),
    centreId: text("centre_id").notNull(),
    status: text("status").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("ck_attendance_status", sql`${t.status} in ('present', 'absent')`)],
);

export const intake = pgTable(
  "intake",
  {
    shiftId: text("shift_id").primaryKey(),
    status: text("status").notNull().default("open"),
    scoreable: integer("scoreable").notNull().default(0),
    sheetSetHash: text("sheet_set_hash"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [check("ck_intake_status", sql`${t.status} in ('open', 'closed')`)],
);

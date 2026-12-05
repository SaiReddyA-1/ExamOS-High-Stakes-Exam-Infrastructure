import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// The bus tables every service owns. Re-exported so drizzle-kit puts them in this service's migrations.
export { inboxTable, outboxTable } from "@ph/platform";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/** Projection of application.confirmed and photo.updated. Name and photo only: nothing else is needed for a card. */
export const candidates = pgTable("candidates", {
  candidateId: text("candidate_id").primaryKey(),
  name: text("name").notNull(),
  photoVersion: integer("photo_version").notNull(),
  photoKey: text("photo_key").notNull(),
  photoSha256: text("photo_sha256").notNull(),
});

/** Projection of seat.assigned, guarded by assignment_version. */
export const seats = pgTable("seats", {
  candidateId: text("candidate_id").primaryKey(),
  assignmentVersion: integer("assignment_version").notNull(),
  centreId: text("centre_id").notNull(),
  centreName: text("centre_name").notNull(),
  centreAddress: text("centre_address").notNull(),
  centreDistrict: text("centre_district").notNull(),
  shiftId: text("shift_id").notNull(),
  shiftDate: text("shift_date").notNull(),
  reportingTime: text("reporting_time").notNull(),
  seatNo: integer("seat_no").notNull(),
  seatType: text("seat_type").notNull(),
});

export const cardRuns = pgTable(
  "card_runs",
  {
    runId: uuid("run_id").primaryKey(),
    total: integer("total").notNull(),
    status: text("status").notNull(),
    startedAt: ts("started_at").notNull(),
    completedAt: ts("completed_at"),
  },
  (t) => [
    check("ck_card_runs_status", sql`${t.status} in ('running', 'completed')`),
    // At most one run in progress: a second POST while one runs is refused by the database itself.
    uniqueIndex("uq_card_runs_one_running").on(t.status).where(sql`${t.status} = 'running'`),
  ],
);

export const cardJobs = pgTable(
  "card_jobs",
  {
    candidateId: text("candidate_id").notNull(),
    cardVersion: integer("card_version").notNull(),
    reason: text("reason").notNull(),
    priority: integer("priority").notNull(),
    runId: uuid("run_id"),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    // Technical times (database now(), never the business clock): the sweeper compares them with real time.
    enqueuedAt: ts("enqueued_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    doneAt: ts("done_at"),
    traceId: text("trace_id").notNull(),
    // Chosen once, on the first start, so every attempt prints the same QR code in the same PDF.
    qrToken: text("qr_token"),
  },
  (t) => [
    primaryKey({ name: "pk_card_jobs", columns: [t.candidateId, t.cardVersion] }),
    check("ck_card_jobs_status", sql`${t.status} in ('pending', 'done')`),
    check("ck_card_jobs_reason", sql`${t.reason} in ('bulk', 'photo_updated', 'reallocated')`),
    index("ix_card_jobs_pending").on(t.enqueuedAt).where(sql`${t.status} = 'pending'`),
    index("ix_card_jobs_run").on(t.runId),
    // "did any job finish lately": the sweeper's progress check
    index("ix_card_jobs_done_at").on(t.doneAt).where(sql`${t.doneAt} is not null`),
  ],
);

export const admitCards = pgTable(
  "admit_cards",
  {
    cardId: uuid("card_id").primaryKey(),
    candidateId: text("candidate_id").notNull(),
    version: integer("version").notNull(),
    assignmentVersion: integer("assignment_version").notNull(),
    photoVersion: integer("photo_version").notNull(),
    objectKey: text("object_key").notNull(),
    qrToken: text("qr_token").notNull(),
    status: text("status").notNull(),
    issuedAt: ts("issued_at").notNull(),
    invalidatedAt: ts("invalidated_at"),
    invalidReason: text("invalid_reason"),
  },
  (t) => [
    check("ck_admit_cards_status", sql`${t.status} in ('valid', 'superseded', 'withdrawn')`),
    uniqueIndex("uq_admit_cards_candidate_version").on(t.candidateId, t.version),
    uniqueIndex("uq_admit_cards_qr_token").on(t.qrToken),
    // INV8: at most one valid card per candidate.
    uniqueIndex("uq_admit_cards_one_valid").on(t.candidateId).where(sql`${t.status} = 'valid'`),
  ],
);

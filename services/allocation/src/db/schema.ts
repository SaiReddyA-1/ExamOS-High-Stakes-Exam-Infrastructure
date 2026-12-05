import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { inboxTable, outboxTable } from "@ph/platform";

export { inboxTable, outboxTable };

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string" });

/**
 * Projection of application.confirmed. Only what the rule reads (audit L6): no name, date of
 * birth or phone is stored here.
 */
export const applicants = pgTable(
  "applicants",
  {
    candidateId: text("candidate_id").primaryKey(),
    districtPrefs: text("district_prefs").array().notNull(),
    needGround: boolean("need_ground").notNull(),
    needScribe: boolean("need_scribe").notNull(),
    appliedAt: ts("applied_at").notNull(),
    // Database time the row arrived; the INV3 self-check only expects a seat for rows older than the last run.
    projectedAt: ts("projected_at").notNull().defaultNow(),
  },
  (t) => [check("ck_applicants_three_prefs", sql`cardinality(${t.districtPrefs}) = 3`)],
);

export const centres = pgTable(
  "centres",
  {
    centreId: text("centre_id").primaryKey(),
    name: text("name").notNull(),
    address: text("address").notNull(),
    district: text("district").notNull(),
    status: text("status").notNull().default("active"),
  },
  (t) => [
    check("ck_centres_status", sql`${t.status} in ('active', 'cancelled')`),
    index("ix_centres_district").on(t.district),
  ],
);

/** One row per physical seat and shift. The number of open rows is the capacity. */
export const seats = pgTable(
  "seats",
  {
    centreId: text("centre_id").notNull(),
    shiftId: text("shift_id").notNull(),
    seatNo: integer("seat_no").notNull(),
    seatType: text("seat_type").notNull(),
    status: text("status").notNull().default("open"),
  },
  (t) => [
    primaryKey({ name: "pk_seats", columns: [t.centreId, t.shiftId, t.seatNo] }),
    // Target of the assignments foreign key, so an assignment's seat type must be the seat's real type.
    unique("uq_seats_seat_and_type").on(t.centreId, t.shiftId, t.seatNo, t.seatType),
    foreignKey({ name: "fk_seats_centre", columns: [t.centreId], foreignColumns: [centres.centreId] }),
    check("ck_seats_shift", sql`${t.shiftId} in ('S1', 'S2', 'S3')`),
    check("ck_seats_type", sql`${t.seatType} in ('general', 'ground', 'scribe')`),
    check("ck_seats_status", sql`${t.status} in ('open', 'withdrawn')`),
    check("ck_seats_seat_no", sql`${t.seatNo} > 0`),
  ],
);

/**
 * Allocation runs. The one-run-at-a-time rule is the partial unique index uq_runs_one_active
 * (hand-written migration 0001), not an application check.
 */
export const runs = pgTable(
  "runs",
  {
    runId: uuid("run_id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    seed: integer("seed").notNull(),
    dryRun: boolean("dry_run").notNull().default(false),
    idempotencyKey: text("idempotency_key"),
    status: text("status").notNull(),
    inputHash: text("input_hash"),
    resultHash: text("result_hash"),
    assigned: integer("assigned").notNull().default(0),
    unplaced: integer("unplaced").notNull().default(0),
    written: integer("written").notNull().default(0),
    superseded: integer("superseded").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    durationMs: integer("duration_ms"),
    cause: jsonb("cause"),
    error: text("error"),
    traceId: text("trace_id").notNull(),
    createdAt: ts("created_at").notNull(),
    completedAt: ts("completed_at"),
    // Set each time a worker claims the run; the stale-run sweeper reads it.
    claimedAt: ts("claimed_at"),
    // Database time the run was requested: every applicant projected before it is in the run's input.
    inputCutoffAt: ts("input_cutoff_at").notNull().defaultNow(),
  },
  (t) => [
    unique("uq_runs_seq").on(t.seq),
    unique("uq_runs_idempotency_key").on(t.idempotencyKey),
    check("ck_runs_kind", sql`${t.kind} in ('full', 'amendment')`),
    check("ck_runs_status", sql`${t.status} in ('queued', 'running', 'completed', 'failed')`),
  ],
);

export const assignments = pgTable(
  "assignments",
  {
    assignmentId: uuid("assignment_id").primaryKey().default(sql`gen_random_uuid()`),
    candidateId: text("candidate_id").notNull(),
    version: integer("version").notNull(),
    centreId: text("centre_id").notNull(),
    shiftId: text("shift_id").notNull(),
    seatNo: integer("seat_no").notNull(),
    seatType: text("seat_type").notNull(),
    prefRank: smallint("pref_rank").notNull(),
    runId: uuid("run_id").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    createdAt: ts("created_at").notNull(),
    supersededAt: ts("superseded_at"),
  },
  (t) => [
    // INV2: the seat exists, and it is of the type the row claims.
    foreignKey({
      name: "fk_assignments_seat",
      columns: [t.centreId, t.shiftId, t.seatNo, t.seatType],
      foreignColumns: [seats.centreId, seats.shiftId, seats.seatNo, seats.seatType],
    }),
    // Only the seat key is a foreign key: every foreign key is a per-row check on the 900,000-row insert,
    // and the applicant and run links are bookkeeping that the INV3 self-check covers.
    // INV2: one active candidate per seat, so never more candidates than seat rows.
    uniqueIndex("uq_assignments_active_seat").on(t.centreId, t.shiftId, t.seatNo).where(sql`status = 'active'`),
    // INV3: at most one active seat per candidate.
    uniqueIndex("uq_assignments_active_candidate").on(t.candidateId).where(sql`status = 'active'`),
    unique("uq_assignments_candidate_version").on(t.candidateId, t.version),
    index("ix_assignments_run").on(t.runId),
    check("ck_assignments_status", sql`${t.status} in ('active', 'superseded')`),
    check("ck_assignments_reason", sql`${t.reason} in ('initial', 'centre_cancelled')`),
    check("ck_assignments_pref_rank", sql`${t.prefRank} between 1 and 4`),
    check("ck_assignments_version", sql`${t.version} > 0`),
  ],
);

/** Candidates the current result could not place (capacity ran out). One row per candidate. */
export const unplaced = pgTable(
  "unplaced",
  {
    candidateId: text("candidate_id").primaryKey(),
    runId: uuid("run_id").notNull(),
    reason: text("reason").notNull(),
  },
  (t) => [
    foreignKey({ name: "fk_unplaced_applicant", columns: [t.candidateId], foreignColumns: [applicants.candidateId] }),
    foreignKey({ name: "fk_unplaced_run", columns: [t.runId], foreignColumns: [runs.runId] }),
    check("ck_unplaced_reason", sql`${t.reason} in ('no_scribe_seat', 'no_ground_seat', 'no_general_seat')`),
  ],
);

/** Small switches set through /control (test only), for example the dry-run flag for the next run. */
export const settings = pgTable("settings", {
  name: text("name").primaryKey(),
  value: jsonb("value").notNull(),
});

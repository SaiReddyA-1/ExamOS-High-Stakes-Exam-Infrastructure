import { sql } from "drizzle-orm";
import {
  boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { inboxTable, outboxTable } from "@ph/platform";

export { inboxTable, outboxTable };

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow();
const shiftCheck = (name: string, column: unknown) => check(name, sql`${column} in ('S1', 'S2', 'S3')`);

/** Projection of application.confirmed: only what ranking and selection need (date of birth, post preferences). */
export const candidates = pgTable("candidates", {
  candidateId: text("candidate_id").primaryKey(),
  dob: date("dob", { mode: "string" }).notNull(),
  postPrefs: text("post_prefs").array().notNull(),
  createdAt: createdAt(),
});

/** One immutable row per published key version of a shift. The marking scheme is data on the version. */
export const answerKeys = pgTable(
  "answer_keys",
  {
    shiftId: text("shift_id").notNull(),
    version: integer("version").notNull(),
    // Random per row, so an in-memory cache of items can never serve a version from before a reset.
    keyId: uuid("key_id").notNull(),
    kind: text("kind").notNull(),
    reason: text("reason").notNull(),
    marking: jsonb("marking").$type<{ correct: string; wrong: string; blank: string }>().notNull(),
    changes: jsonb("changes").$type<unknown[]>().notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "pk_answer_keys", columns: [t.shiftId, t.version] }),
    uniqueIndex("uq_answer_keys_key_id").on(t.keyId),
    shiftCheck("ck_answer_keys_shift", t.shiftId),
    check("ck_answer_keys_kind", sql`${t.kind} in ('provisional', 'final')`),
    check("ck_answer_keys_version", sql`${t.version} >= 1`),
  ],
);

export const answerKeyItems = pgTable(
  "answer_key_items",
  {
    shiftId: text("shift_id").notNull(),
    version: integer("version").notNull(),
    questionNo: smallint("question_no").notNull(),
    accepted: text("accepted").array().notNull(),
    dropped: boolean("dropped").notNull(),
  },
  (t) => [
    primaryKey({ name: "pk_answer_key_items", columns: [t.shiftId, t.version, t.questionNo] }),
    foreignKey({ name: "fk_answer_key_items_key", columns: [t.shiftId, t.version], foreignColumns: [answerKeys.shiftId, answerKeys.version] }),
    check("ck_answer_key_items_question", sql`${t.questionNo} between 1 and 150`),
  ],
);

/** One row per sheet released by scanning; the answers follow the highest readVersion. */
export const responses = pgTable(
  "responses",
  {
    sheetId: text("sheet_id").primaryKey(),
    candidateId: text("candidate_id").notNull(),
    shiftId: text("shift_id").notNull(),
    answers: text("answers").notNull(),
    imageKey: text("image_key").notNull(),
    imageSha256: text("image_sha256").notNull(),
    readVersion: integer("read_version").notNull(),
    source: text("source").notNull(),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [
    // INV4: one scoreable sheet per candidate.
    uniqueIndex("uq_responses_active_candidate").on(t.candidateId).where(sql`status = 'active'`),
    index("ix_responses_shift_sheet").on(t.shiftId, t.sheetId),
    shiftCheck("ck_responses_shift", t.shiftId),
    check("ck_responses_status", sql`${t.status} in ('active', 'void')`),
    check("ck_responses_answers", sql`${t.answers} ~ '^[A-D-]{150}$'`),
  ],
);

export const scores = pgTable(
  "scores",
  {
    sheetId: text("sheet_id").notNull(),
    shiftId: text("shift_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    readVersion: integer("read_version").notNull(),
    raw: numeric("raw", { precision: 7, scale: 2 }).notNull(),
    correct: smallint("correct").notNull(),
    wrong: smallint("wrong").notNull(),
    blank: smallint("blank").notNull(),
    dropped: smallint("dropped").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // INV4: never scored twice against the same key version.
    primaryKey({ name: "pk_scores", columns: [t.sheetId, t.keyVersion] }),
    foreignKey({ name: "fk_scores_response", columns: [t.sheetId], foreignColumns: [responses.sheetId] }),
    foreignKey({ name: "fk_scores_key", columns: [t.shiftId, t.keyVersion], foreignColumns: [answerKeys.shiftId, answerKeys.version] }),
    index("ix_scores_shift_key").on(t.shiftId, t.keyVersion),
    check("ck_scores_counts", sql`${t.correct} + ${t.wrong} + ${t.blank} + ${t.dropped} = 150`),
  ],
);

export const rescoreRuns = pgTable(
  "rescore_runs",
  {
    runId: uuid("run_id").primaryKey(),
    shiftId: text("shift_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    totalChunks: integer("total_chunks").notNull(),
    doneChunks: integer("done_chunks").notNull().default(0),
    status: text("status").notNull(),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    uniqueIndex("uq_rescore_runs_key").on(t.shiftId, t.keyVersion),
    check("ck_rescore_runs_status", sql`${t.status} in ('running', 'completed', 'failed')`),
    check("ck_rescore_runs_progress", sql`${t.doneChunks} between 0 and ${t.totalChunks}`),
  ],
);

export const rescoreChunks = pgTable(
  "rescore_chunks",
  {
    runId: uuid("run_id").notNull().references(() => rescoreRuns.runId),
    chunkNo: integer("chunk_no").notNull(),
    fromSheet: text("from_sheet").notNull(),
    toSheet: text("to_sheet").notNull(),
    sheetCount: integer("sheet_count").notNull(),
    status: text("status").notNull().default("pending"),
    // Technical time (clock.realNow): when the job was last put on the queue and when a worker last took it.
    enqueuedAt: timestamp("enqueued_at", { withTimezone: true, mode: "string" }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }),
    attempts: integer("attempts").notNull().default(0),
    // How often the sweeper put this chunk back on the queue; past a cap the chunk fails with an alert.
    sweeps: integer("sweeps").notNull().default(0),
    doneAt: timestamp("done_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    primaryKey({ name: "pk_rescore_chunks", columns: [t.runId, t.chunkNo] }),
    check("ck_rescore_chunks_status", sql`${t.status} in ('pending', 'done', 'failed')`),
    index("ix_rescore_chunks_pending").on(t.enqueuedAt).where(sql`status = 'pending'`),
  ],
);

/** Projection of intake.closed: the count and the sheet set hash scanning promises for a shift. */
export const intakeClosed = pgTable(
  "intake_closed",
  {
    shiftId: text("shift_id").primaryKey(),
    scoreable: integer("scoreable").notNull(),
    sheetSetHash: text("sheet_set_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [shiftCheck("ck_intake_closed_shift", t.shiftId)],
);

export const pipelineRuns = pgTable(
  "pipeline_runs",
  {
    id: uuid("id").primaryKey(),
    trigger: text("trigger").notNull(),
    // A double submit or a second trigger for the same inputs finds this row instead of starting another run.
    dedupeKey: text("dedupe_key").notNull(),
    kindOfRevision: text("kind_of_revision").notNull(),
    reason: text("reason").notNull(),
    keyVersions: jsonb("key_versions").$type<Record<string, number>>().notNull(),
    status: text("status").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("uq_pipeline_runs_dedupe").on(t.dedupeKey),
    check("ck_pipeline_runs_status", sql`${t.status} in ('running', 'completed', 'failed')`),
    check("ck_pipeline_runs_kind", sql`${t.kindOfRevision} in ('provisional', 'final', 'correction')`),
  ],
);

export const pipelineSteps = pgTable(
  "pipeline_steps",
  {
    runId: uuid("run_id").notNull().references(() => pipelineRuns.id),
    step: text("step").notNull(),
    seq: smallint("seq").notNull(),
    status: text("status").notNull(),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    enqueuedAt: timestamp("enqueued_at", { withTimezone: true, mode: "string" }),
    // Technical time the step first began waiting for completeness; past a limit the step fails with an alert.
    waitingSince: timestamp("waiting_since", { withTimezone: true, mode: "string" }),
    normalisationVersion: integer("normalisation_version"),
    revisionNo: integer("revision_no"),
  },
  (t) => [
    primaryKey({ name: "pk_pipeline_steps", columns: [t.runId, t.step] }),
    check("ck_pipeline_steps_step", sql`${t.step} in ('normalise', 'build_revision')`),
    check("ck_pipeline_steps_status", sql`${t.status} in ('blocked', 'pending', 'waiting', 'done', 'failed')`),
  ],
);

export const normalisationVersions = pgTable("normalisation_versions", {
  version: integer("version").primaryKey(),
  reason: text("reason").notNull(),
  keyVersions: jsonb("key_versions").$type<Record<string, number>>().notNull(),
  overallMean: numeric("overall_mean", { precision: 12, scale: 6 }).notNull(),
  overallSd: numeric("overall_sd", { precision: 12, scale: 6 }).notNull(),
  overallN: integer("overall_n").notNull(),
  overrides: jsonb("overrides"),
  pipelineRunId: uuid("pipeline_run_id"),
  createdAt: createdAt(),
});

export const normalisationShiftParams = pgTable(
  "normalisation_shift_params",
  {
    version: integer("version").notNull().references(() => normalisationVersions.version),
    shiftId: text("shift_id").notNull(),
    mean: numeric("mean", { precision: 12, scale: 6 }).notNull(),
    sd: numeric("sd", { precision: 12, scale: 6 }).notNull(),
    n: integer("n").notNull(),
  },
  (t) => [
    primaryKey({ name: "pk_normalisation_shift_params", columns: [t.version, t.shiftId] }),
    shiftCheck("ck_normalisation_shift_params_shift", t.shiftId),
    check("ck_normalisation_shift_params_sd", sql`${t.sd} >= 0`),
  ],
);

/** The normalised mark of every response in a normalisation version, derived from the stored parameters only. */
export const normalisedMarks = pgTable(
  "normalised_marks",
  {
    version: integer("version").notNull().references(() => normalisationVersions.version),
    sheetId: text("sheet_id").notNull(),
    candidateId: text("candidate_id").notNull(),
    shiftId: text("shift_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    raw: numeric("raw", { precision: 7, scale: 2 }).notNull(),
    normalised: numeric("normalised", { precision: 7, scale: 2 }).notNull(),
  },
  (t) => [
    primaryKey({ name: "pk_normalised_marks", columns: [t.version, t.sheetId] }),
    foreignKey({ name: "fk_normalised_marks_score", columns: [t.sheetId, t.keyVersion], foreignColumns: [scores.sheetId, scores.keyVersion] }),
  ],
);

export const resultRevisions = pgTable(
  "result_revisions",
  {
    revisionNo: integer("revision_no").primaryKey(),
    kind: text("kind").notNull(),
    reason: text("reason").notNull(),
    keyVersions: jsonb("key_versions").$type<Record<string, number>>().notNull(),
    normalisationVersion: integer("normalisation_version").references(() => normalisationVersions.version),
    status: text("status").notNull(),
    publishAt: timestamp("publish_at", { withTimezone: true, mode: "string" }),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "string" }),
    snapshotKey: text("snapshot_key").notNull(),
    snapshotSha256: text("snapshot_sha256"),
    entryCount: integer("entry_count").notNull().default(0),
    changedCount: integer("changed_count").notNull().default(0),
    meritHash: text("merit_hash"),
    gateEvidence: jsonb("gate_evidence"),
    supersedes: integer("supersedes"),
    // The approved revision this one was diffed against when it was built (null for the first revision).
    baseRevision: integer("base_revision"),
    pipelineRunId: uuid("pipeline_run_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("uq_result_revisions_pipeline_run").on(t.pipelineRunId),
    check("ck_result_revisions_kind", sql`${t.kind} in ('provisional', 'final', 'correction')`),
    check("ck_result_revisions_status", sql`${t.status} in ('building', 'draft', 'approved', 'failed')`),
    // INV7: a revision always says why it exists.
    check("ck_result_revisions_reason", sql`length(trim(${t.reason})) > 0`),
    check("ck_result_revisions_snapshot", sql`${t.status} in ('building', 'failed') or ${t.snapshotSha256} is not null`),
    check("ck_result_revisions_publish_at", sql`${t.status} <> 'approved' or ${t.publishAt} is not null`),
    // INV5: a final or correction revision always names its normalisation version.
    check("ck_result_revisions_normalisation", sql`${t.kind} = 'provisional' or ${t.normalisationVersion} is not null`),
  ],
);

/** Immutable per revision: there is no update path; a change is a new revision. */
export const resultEntries = pgTable(
  "result_entries",
  {
    revisionNo: integer("revision_no").notNull().references(() => resultRevisions.revisionNo),
    candidateId: text("candidate_id").notNull(),
    shiftId: text("shift_id").notNull(),
    // INV5 provenance: sheet, image hash, key version (and the normalisation version on final revisions).
    sheetId: text("sheet_id").notNull(),
    imageSha256: text("image_sha256").notNull(),
    keyVersion: integer("key_version").notNull(),
    normalisationVersion: integer("normalisation_version"),
    raw: numeric("raw", { precision: 7, scale: 2 }).notNull(),
    normalised: numeric("normalised", { precision: 7, scale: 2 }),
    correct: smallint("correct").notNull(),
    wrong: smallint("wrong").notNull(),
    blank: smallint("blank").notNull(),
    dropped: smallint("dropped").notNull(),
    rank: integer("rank"),
    selectedPost: text("selected_post"),
    departmentId: text("department_id"),
    changed: boolean("changed").notNull(),
    explanation: jsonb("explanation"),
  },
  (t) => [
    primaryKey({ name: "pk_result_entries", columns: [t.revisionNo, t.candidateId] }),
    check("ck_result_entries_normalised", sql`(${t.normalised} is null) = (${t.normalisationVersion} is null)`),
  ],
);

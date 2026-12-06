import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { SNAPSHOT_BUCKET, snapshotKey, type SnapshotEntry } from "@ph/contracts";
import { crashPoint, logger, storage, type Tx } from "@ph/platform";
import { one } from "../db/client.js";
import { latestKeys } from "../db/keys.js";
import { lockGlobal } from "../db/locks.js";
import { gapFill } from "../db/scores.js";
import { resultEntries } from "../db/schema.js";
import { buildSnapshot } from "../domain/snapshot.js";
import { computeEntries, type BuildPlan } from "../usecases/entries.js";
import { lockStep } from "./normalise.js";

const INSERT_BATCH = 5_000;

async function normalisationOf(tx: Tx, runId: string): Promise<number | null> {
  const found = await one<{ v: number | null }>(tx, sql`
    select normalisation_version as v from pipeline_steps where run_id = ${runId} and step = 'normalise'`);
  return found?.v ?? null;
}

/**
 * Phase A, one transaction: reserve the revision number by inserting the row as 'building' (its snapshot key is
 * fixed by the number), and for a provisional revision gap-fill scores at the run's key versions. A re-run finds
 * the same row and the same number.
 */
async function reserve(db: NodePgDatabase, runId: string): Promise<BuildPlan | null> {
  return db.transaction(async (tx) => {
    const run = await lockStep(tx, runId, "build_revision");
    if (!run || run.status !== "pending") return null;
    const normalisationVersion = run.kind === "provisional" ? null : await normalisationOf(tx, runId);
    if (run.kind !== "provisional" && normalisationVersion === null) throw new Error("final revision without a normalisation version");
    if (run.kind === "provisional") {
      for (const head of await latestKeys(tx)) if (run.keyVersions[head.shiftId] === head.version) await gapFill(tx, head);
    }
    await lockGlobal(tx, "revisions");
    const existing = await one<{ revisionNo: number; status: string }>(tx, sql`
      select revision_no as "revisionNo", status from result_revisions where pipeline_run_id = ${runId}`);
    // What the public saw last: entries are diffed against it, whatever drafts exist in between (audit F1).
    const approved = await one<{ n: number | null }>(tx, sql`select max(revision_no)::int as n from result_revisions where status = 'approved'`);
    const baseRevision = approved?.n ?? null;
    let revisionNo = existing?.revisionNo;
    // A retry of a failed build takes its own number back.
    if (existing?.status === "failed") {
      await tx.execute(sql`update result_revisions set status = 'building' where revision_no = ${existing.revisionNo}`);
    }
    if (revisionNo === undefined) {
      const next = await one<{ n: number }>(tx, sql`select coalesce(max(revision_no), 0)::int + 1 as n from result_revisions`);
      revisionNo = next?.n ?? 1;
      await tx.execute(sql`
        insert into result_revisions (revision_no, kind, reason, key_versions, normalisation_version, status, snapshot_key, supersedes, base_revision, pipeline_run_id)
        values (${revisionNo}, ${run.kind}, ${run.reason}, ${JSON.stringify(run.keyVersions)}::jsonb, ${normalisationVersion}, 'building',
                ${snapshotKey(revisionNo)}, ${baseRevision}, ${baseRevision}, ${runId})`);
    } else {
      await tx.execute(sql`update result_revisions set base_revision = ${baseRevision} where revision_no = ${revisionNo} and status = 'building'`);
    }
    return { revisionNo, kind: run.kind, keyVersions: run.keyVersions, normalisationVersion, baseRevision };
  });
}

function entryRow(revisionNo: number, e: SnapshotEntry): typeof resultEntries.$inferInsert {
  return {
    revisionNo, candidateId: e.candidateId, shiftId: e.shiftId, sheetId: e.sheetId, imageSha256: e.imageSha256,
    keyVersion: e.keyVersion, normalisationVersion: e.normalisationVersion, raw: e.raw, normalised: e.normalised,
    correct: e.correct, wrong: e.wrong, blank: e.blank, dropped: e.dropped, rank: e.rank,
    selectedPost: e.selectedPost, departmentId: e.departmentId, changed: e.changed, explanation: e.explanation,
  };
}

/** Phase C, one transaction: entries, the draft row with the snapshot hash, step and run done. */
async function commitDraft(db: NodePgDatabase, runId: string, plan: BuildPlan, entries: SnapshotEntry[], sha256: string): Promise<void> {
  await db.transaction(async (tx) => {
    const run = await lockStep(tx, runId, "build_revision");
    if (!run || run.status !== "pending") return;
    const rev = await one<{ status: string }>(tx, sql`
      select status from result_revisions where revision_no = ${plan.revisionNo} for update`);
    if (rev?.status !== "building") return;
    const values = entries.map((e) => entryRow(plan.revisionNo, e));
    for (let i = 0; i < values.length; i += INSERT_BATCH) await tx.insert(resultEntries).values(values.slice(i, i + INSERT_BATCH));
    const changed = entries.filter((e) => e.changed).length;
    await tx.execute(sql`update result_revisions set status = 'draft', snapshot_sha256 = ${sha256}, entry_count = ${entries.length},
      changed_count = ${changed} where revision_no = ${plan.revisionNo}`);
    await tx.execute(sql`update pipeline_steps set status = 'done', error = null, revision_no = ${plan.revisionNo}
      where run_id = ${runId} and step = 'build_revision'`);
    await tx.execute(sql`update pipeline_runs set status = 'completed' where id = ${runId}`);
    logger.info({ pipelineRunId: runId, revisionNo: plan.revisionNo, entries: entries.length, changed }, "draft revision built");
  });
}

/**
 * build_revision: reserve (A), compute entries and the snapshot outside any transaction, upload it, then commit (C).
 * The snapshot is deterministic, so a crash after the upload ("scoring.after_snapshot") and a re-run write the same
 * bytes to the same key and store the same sha256.
 */
export async function runBuildRevision(db: NodePgDatabase, runId: string): Promise<void> {
  const plan = await reserve(db, runId);
  if (!plan) return;
  const entries = await computeEntries(db, plan);
  const snapshot = buildSnapshot(entries);
  await storage.ensureBucket(SNAPSHOT_BUCKET);
  await storage.put(SNAPSHOT_BUCKET, snapshotKey(plan.revisionNo), snapshot.body, "application/x-ndjson");
  await crashPoint("scoring.after_snapshot");
  await commitDraft(db, runId, plan, entries, snapshot.sha256);
}

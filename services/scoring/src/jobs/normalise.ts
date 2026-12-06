import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, enqueue, logger, type Tx } from "@ph/platform";
import { one } from "../db/client.js";
import { latestKeys } from "../db/keys.js";
import { lockGlobal, lockShift, realTs } from "../db/locks.js";
import { gapFill } from "../db/scores.js";
import { STEP_PRIORITY, completenessBlockers, keyVersionsText, type KeyVersions } from "../usecases/pipeline.js";

interface StepRun {
  status: string;
  keyVersions: KeyVersions;
  kind: "provisional" | "final" | "correction";
  reason: string;
}

export async function lockStep(tx: Tx, runId: string, step: string): Promise<StepRun | undefined> {
  return one<StepRun & Record<string, unknown>>(tx, sql`
    select s.status, r.key_versions as "keyVersions", r.kind_of_revision as kind, r.reason
    from pipeline_steps s join pipeline_runs r on r.id = s.run_id
    where s.run_id = ${runId} and s.step = ${step}
    for update of s`);
}

export async function failRun(tx: Tx, runId: string, step: string, error: string): Promise<void> {
  await tx.execute(sql`update pipeline_steps set status = 'failed', error = ${error} where run_id = ${runId} and step = ${step}`);
  if (step === "build_revision") {
    await tx.execute(sql`update result_revisions set status = 'failed' where pipeline_run_id = ${runId} and status = 'building'`);
  }
  await tx.execute(sql`update pipeline_runs set status = 'failed' where id = ${runId}`);
  logger.warn({ pipelineRunId: runId, step, error }, "pipeline step failed");
}

/** A run is for one key version set; a newer key published since then makes it stale (a new run follows). */
async function staleReason(tx: Tx, kv: KeyVersions): Promise<string | null> {
  const latest = await latestKeys(tx);
  for (const head of latest) {
    const wanted = kv[head.shiftId];
    if (wanted === undefined) return `shift ${head.shiftId} has a key but is not in this run`;
    if (head.version !== wanted || head.kind !== "final") return `shift ${head.shiftId} is now at key v${head.version} (${head.kind})`;
  }
  return null;
}

/**
 * Parameters in SQL numeric, rounded half away from zero to 6 places and stored (frozen arithmetic, TASKS
 * "Contracts" step 3). Returns the new normalisation version.
 */
async function storeParameters(tx: Tx, kv: KeyVersions, runId: string, reason: string): Promise<number> {
  await lockGlobal(tx, "normalisation");
  const next = await one<{ v: number }>(tx, sql`select coalesce(max(version), 0)::int + 1 as v from normalisation_versions`);
  const version = next?.v ?? 1;
  const population = sql`
    from responses r
    join jsonb_each_text(${JSON.stringify(kv)}::jsonb) kv on kv.key = r.shift_id
    join scores s on s.sheet_id = r.sheet_id and s.key_version = kv.value::int
    where r.status = 'active'`;
  await tx.execute(sql`
    insert into normalisation_versions (version, reason, key_versions, overall_mean, overall_sd, overall_n, pipeline_run_id)
    select ${version}, ${reason}, ${JSON.stringify(kv)}::jsonb, round(avg(s.raw), 6), round(stddev_pop(s.raw), 6), count(*)::int, ${runId}
    ${population}`);
  await tx.execute(sql`
    insert into normalisation_shift_params (version, shift_id, mean, sd, n)
    select ${version}, r.shift_id, round(avg(s.raw), 6), round(stddev_pop(s.raw), 6), count(*)::int
    ${population}
    group by r.shift_id`);
  return version;
}

/**
 * Marks from the STORED parameters only (step 4): numerator first (exact in numeric), one division, one rounding
 * to 2 places. The numerator is widened to scale 24 so the single division keeps far more digits than any tie
 * needs; PostgreSQL's default division scale (about 16 significant digits) could in rare cases round a value
 * just under a half up to the half before the final round.
 */
async function storeNormalisedMarks(tx: Tx, version: number, kv: KeyVersions): Promise<number> {
  const result = await tx.execute(sql`
    insert into normalised_marks (version, sheet_id, candidate_id, shift_id, key_version, raw, normalised)
    select ${version}, r.sheet_id, r.candidate_id, r.shift_id, s.key_version, s.raw,
      case when p.sd = 0 then round(o.overall_mean, 2)
           else round(((o.overall_mean * p.sd + (s.raw - p.mean) * o.overall_sd)::numeric(48, 24)) / p.sd, 2)
      end
    from responses r
    join jsonb_each_text(${JSON.stringify(kv)}::jsonb) kv on kv.key = r.shift_id
    join scores s on s.sheet_id = r.sheet_id and s.key_version = kv.value::int
    join normalisation_shift_params p on p.version = ${version} and p.shift_id = r.shift_id
    join normalisation_versions o on o.version = ${version}
    where r.status = 'active'`);
  return result.rowCount ?? 0;
}

/**
 * The normalise step, idempotent in one transaction: gap-fill missing scores at the final keys, check the response
 * sets against intake.closed (wait if they differ), store parameters and marks, then unblock build_revision.
 */
export async function runNormalise(db: NodePgDatabase, runId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const run = await lockStep(tx, runId, "normalise");
    if (!run || (run.status !== "pending" && run.status !== "waiting")) return;
    // INV5 (audit F4): no sheet.read may change a score or a response of these shifts while the parameters and the
    // marks are computed. sheet.read holds the shift lock shared, so this exclusive lock waits for the ones in
    // flight and holds the next ones back until commit. Always in shift order, so two steps cannot deadlock.
    for (const shiftId of Object.keys(run.keyVersions).sort()) await lockShift(tx, shiftId, "exclusive");
    const stale = await staleReason(tx, run.keyVersions);
    if (stale) return failRun(tx, runId, "normalise", `keys changed since this run started: ${stale}`);
    const heads = (await latestKeys(tx)).filter((h) => run.keyVersions[h.shiftId] === h.version);
    for (const head of heads) await gapFill(tx, head);
    const blockers = await completenessBlockers(tx, run.keyVersions);
    if (blockers.length > 0) {
      await tx.execute(sql`update pipeline_steps set status = 'waiting', error = ${`waiting for: ${blockers.map((b) => b.detail).join("; ")}`},
        waiting_since = coalesce(waiting_since, ${realTs(clock.realNow())})
        where run_id = ${runId} and step = 'normalise'`);
      logger.info({ pipelineRunId: runId, blockers: blockers.length }, "normalise waiting for completeness");
      return;
    }
    const reason = `normalisation of ${keyVersionsText(run.keyVersions)}`;
    const version = await storeParameters(tx, run.keyVersions, runId, reason);
    const marks = await storeNormalisedMarks(tx, version, run.keyVersions);
    await tx.execute(sql`update pipeline_steps set status = 'done', error = null, waiting_since = null, normalisation_version = ${version}
      where run_id = ${runId} and step = 'normalise'`);
    await tx.execute(sql`update pipeline_steps set status = 'pending', enqueued_at = ${realTs(clock.realNow())}
      where run_id = ${runId} and step = 'build_revision'`);
    await enqueue(tx, "scoring.jobs", { kind: "build_revision", pipelineRunId: runId, kindOfRevision: run.kind, reason: run.reason }, { priority: STEP_PRIORITY });
    logger.info({ pipelineRunId: runId, normalisationVersion: version, marks }, "normalisation stored");
  });
}

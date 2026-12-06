import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, conflict, enqueue, logger, notFound } from "@ph/platform";
import { one, rows } from "../db/client.js";
import { realTs } from "../db/locks.js";
import { CHUNK_PRIORITY } from "./rescore.js";
import { STEP_PRIORITY } from "./pipeline.js";

interface StepView {
  step: string;
  status: "pending" | "running" | "done" | "failed";
  error: string | null;
  attempts: number;
}

interface RunView {
  id: string;
  trigger: string;
  status: "running" | "completed" | "failed";
  steps: StepView[];
}

// "blocked" (waiting for the step before) and "waiting" (for completeness) are both shown as pending; the error
// text says what it waits for.
const shownStatus = (s: string): StepView["status"] => (s === "done" || s === "failed" ? s : "pending");

/** GET /admin/pipeline: rescore runs (one per key version) and the normalise and build runs, newest first. */
export async function listPipeline(db: NodePgDatabase): Promise<RunView[]> {
  const runs = await rows<{ id: string; trigger: string; status: RunView["status"]; createdAt: string }>(db, sql`
    select id, trigger, status, created_at::text as "createdAt" from pipeline_runs order by created_at desc, id limit 200`);
  const steps = await rows<{ runId: string; step: string; status: string; error: string | null; attempts: number }>(db, sql`
    select run_id as "runId", step, status, error, attempts from pipeline_steps order by seq`);
  const rescores = await rows<{ id: string; shiftId: string; keyVersion: number; status: string; done: number; total: number; createdAt: string }>(db, sql`
    select run_id as id, shift_id as "shiftId", key_version as "keyVersion", status, done_chunks as done, total_chunks as total,
      created_at::text as "createdAt" from rescore_runs order by created_at desc limit 200`);
  const out: (RunView & { createdAt: string })[] = runs.map((r) => ({
    ...r,
    steps: steps.filter((s) => s.runId === r.id).map((s) => ({ step: s.step, status: shownStatus(s.status), error: s.error, attempts: s.attempts })),
  }));
  for (const r of rescores) {
    out.push({
      id: r.id, trigger: `key ${r.shiftId} v${r.keyVersion} published`, createdAt: r.createdAt,
      status: r.status === "completed" ? "completed" : r.status === "failed" ? "failed" : "running",
      steps: [{
        step: `rescore ${r.done}/${r.total} chunks`, status: r.status === "completed" ? "done" : r.status === "failed" ? "failed" : "running",
        error: r.status === "failed" ? "a chunk keeps getting lost; POST /admin/pipeline/:id/retry puts it back" : null, attempts: 0,
      }],
    });
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return out.map(({ createdAt: _createdAt, ...rest }) => rest);
}

async function retryRescore(db: NodePgDatabase, runId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const pending = await rows<{ chunkNo: number }>(tx, sql`
      update rescore_chunks set enqueued_at = ${realTs(clock.realNow())}, started_at = null, sweeps = 0, status = 'pending'
      where run_id = ${runId} and status in ('pending', 'failed') returning chunk_no as "chunkNo"`);
    await tx.execute(sql`update rescore_runs set status = 'running' where run_id = ${runId} and status = 'failed'`);
    for (const c of pending) await enqueue(tx, "scoring.jobs", { kind: "rescore_chunk", runId, chunkNo: c.chunkNo }, { priority: CHUNK_PRIORITY });
    return pending.length;
  });
}

/**
 * POST /admin/pipeline/:id/retry: a failed or waiting step goes back on the queue (attempts reset); for a rescore run,
 * its pending chunks do. Every step is idempotent, so a retry of work that was in fact still running is harmless.
 */
export async function retryPipeline(db: NodePgDatabase, id: string): Promise<{ requeued: number }> {
  const isRescore = await one<{ id: string }>(db, sql`select run_id as id from rescore_runs where run_id::text = ${id}`);
  if (isRescore) {
    const n = await retryRescore(db, id);
    if (n === 0) throw conflict("NOTHING_TO_RETRY", "every chunk of this run is done");
    return { requeued: n };
  }
  return db.transaction(async (tx) => {
    const run = await one<{ kind: string; reason: string }>(tx, sql`
      select kind_of_revision as kind, reason from pipeline_runs where id::text = ${id} for update`);
    if (!run) throw notFound("PIPELINE_RUN_NOT_FOUND", "no such pipeline run");
    const step = await one<{ step: string }>(tx, sql`
      update pipeline_steps set status = 'pending', attempts = 0, error = null, waiting_since = null, enqueued_at = ${realTs(clock.realNow())}
      where run_id = ${id}::uuid and status in ('failed', 'waiting') returning step`);
    if (!step) throw conflict("NOTHING_TO_RETRY", "no step of this run is failed or waiting");
    await tx.execute(sql`update pipeline_runs set status = 'running' where id = ${id}::uuid`);
    const payload = step.step === "normalise"
      ? { kind: "normalise", pipelineRunId: id }
      : { kind: "build_revision", pipelineRunId: id, kindOfRevision: run.kind, reason: run.reason };
    await enqueue(tx, "scoring.jobs", payload, { priority: STEP_PRIORITY });
    logger.info({ pipelineRunId: id, step: step.step }, "pipeline step retried");
    return { requeued: 1 };
  });
}

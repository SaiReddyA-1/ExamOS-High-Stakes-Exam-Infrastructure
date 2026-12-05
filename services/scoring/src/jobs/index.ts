import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { DEFAULT_MAX_ATTEMPTS, ScoringJobSchema, type Envelope } from "@ph/contracts";
import { PermanentError, emit, logger } from "@ph/platform";
import { one } from "../db/client.js";
import { RuleError } from "../domain/errors.js";
import { runBuildRevision } from "./build-revision.js";
import { runNormalise } from "./normalise.js";
import { runRescoreChunk } from "./rescore-chunk.js";

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 1_000);

/**
 * Counts a failed attempt on the step row. The last attempt (or a permanent error) marks the step and the run
 * failed and raises an alert; POST /admin/pipeline/:id/retry puts it back. Written in its own transaction because
 * the job's transaction has rolled back.
 */
async function recordStepFailure(db: NodePgDatabase, runId: string, step: string, err: unknown): Promise<void> {
  const permanent = err instanceof PermanentError || err instanceof RuleError;
  const error = reasonOf(err);
  await db.transaction(async (tx) => {
    const row = await one<{ attempts: number; status: string }>(tx, sql`
      update pipeline_steps set attempts = attempts + 1, error = ${error}
      where run_id = ${runId} and step = ${step} and status = 'pending'
      returning attempts, status`);
    if (!row) return;
    if (!permanent && row.attempts < DEFAULT_MAX_ATTEMPTS) return;
    await tx.execute(sql`update pipeline_steps set status = 'failed' where run_id = ${runId} and step = ${step}`);
    await tx.execute(sql`update pipeline_runs set status = 'failed' where id = ${runId}`);
    // A failed build gives up its revision row for good (audit F2): it never blocks the next revision. A retry reopens it.
    if (step === "build_revision") {
      await tx.execute(sql`update result_revisions set status = 'failed' where pipeline_run_id = ${runId} and status = 'building'`);
    }
    await emit(tx, "ops.alert", 1, runId, {
      code: "PIPELINE_STEP_FAILED", severity: "critical", message: "a scoring pipeline step failed",
      context: { pipelineRunId: runId, step, attempts: row.attempts, error },
    });
  });
  logger.warn({ pipelineRunId: runId, step, permanent }, "pipeline step attempt failed");
}

async function runStep(db: NodePgDatabase, runId: string, step: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    await recordStepFailure(db, runId, step, err);
    throw err instanceof RuleError ? new PermanentError(err.message) : err;
  }
}

/** The one handler for scoring.jobs. The payload is validated here as well as by the platform (audit C7). */
export function jobHandler(db: NodePgDatabase): (env: Envelope) => Promise<void> {
  return async (env) => {
    const parsed = ScoringJobSchema.safeParse(env.payload);
    if (!parsed.success) throw new PermanentError(`invalid scoring job: ${parsed.error.message}`);
    const job = parsed.data;
    if (job.kind === "rescore_chunk") return runRescoreChunk(db, job.runId, job.chunkNo);
    if (job.kind === "normalise") return runStep(db, job.pipelineRunId, "normalise", () => runNormalise(db, job.pipelineRunId));
    return runStep(db, job.pipelineRunId, "build_revision", () => runBuildRevision(db, job.pipelineRunId));
  };
}

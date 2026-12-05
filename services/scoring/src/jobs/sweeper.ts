import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, emit, enqueue, logger } from "@ph/platform";
import { chunkSweepVerdict, waitVerdict } from "../domain/limits.js";
import { rows } from "../db/client.js";
import { realTs } from "../db/locks.js";
import { CHUNK_PRIORITY } from "../usecases/rescore.js";
import { failRun } from "./normalise.js";
import { STEP_PRIORITY, completenessBlockers, maybeStartFinalPipeline, type KeyVersions } from "../usecases/pipeline.js";

export interface QueueDepth {
  ready: number;
  unacked: number;
}

/** scoring.jobs depth from the RabbitMQ management API (up to 5 s stale). Undefined when it cannot be read. */
export function managementDepth(config: { MGMT_BASE_URL: string; MGMT_AUTH: string; RABBITMQ_VHOST: string }) {
  return async (queue: string): Promise<QueueDepth | undefined> => {
    try {
      const res = await fetch(`${config.MGMT_BASE_URL}/api/queues/${encodeURIComponent(config.RABBITMQ_VHOST)}/${encodeURIComponent(queue)}`, {
        headers: { authorization: config.MGMT_AUTH },
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) return undefined;
      const q = (await res.json()) as { messages_ready?: number; messages_unacknowledged?: number };
      return { ready: q.messages_ready ?? 0, unacked: q.messages_unacknowledged ?? 0 };
    } catch {
      return undefined;
    }
  };
}

interface SweepDeps {
  db: NodePgDatabase;
  staleMs: number;
  /** real time a normalise step may wait for completeness before it fails (audit F5) */
  stepWaitLimitMs: number;
  /** how often one lost chunk is re-enqueued before it fails (audit F5) */
  chunkMaxSweeps: number;
  depth: (queue: string) => Promise<QueueDepth | undefined>;
}

/**
 * "Only lost work" (audit, same rule as admitcard): a pending chunk is re-enqueued when its lease expired (a worker
 * took it more than CHUNK_STALE_MS of real time ago and never finished), or when it was enqueued that long ago and
 * scoring.jobs is idle (0 ready, 0 unacked), which means its message is gone. A slow but healthy queue never gets
 * duplicates. Real time, never business time: a clock advance must not make in-flight chunks look stale.
 */
export async function sweepLostChunks(deps: SweepDeps): Promise<number> {
  const now = clock.realNow();
  const stale = realTs(now - deps.staleMs);
  const depth = await deps.depth("scoring.jobs");
  const idle = depth !== undefined && depth.ready === 0 && depth.unacked === 0;
  return deps.db.transaction(async (tx) => {
    const lost = await rows<{ runId: string; chunkNo: number; sweeps: number }>(tx, sql`
      select run_id as "runId", chunk_no as "chunkNo", sweeps from rescore_chunks
      where status = 'pending' and enqueued_at < ${stale}
        and ((started_at is not null and started_at < ${stale}) or (${idle}::boolean and started_at is null))
      order by enqueued_at limit 500
      for update skip locked`);
    let requeued = 0;
    for (const c of lost) {
      if (chunkSweepVerdict(c.sweeps, deps.chunkMaxSweeps) === "give_up") {
        // A chunk that keeps getting lost or dead-lettered is poison: stop the loop, fail it and its run, say so once.
        await tx.execute(sql`update rescore_chunks set status = 'failed' where run_id = ${c.runId} and chunk_no = ${c.chunkNo}`);
        await tx.execute(sql`update rescore_runs set status = 'failed' where run_id = ${c.runId}`);
        await emit(tx, "ops.alert", 1, c.runId, {
          code: "RESCORE_CHUNK_STUCK", severity: "critical", message: "a rescore chunk keeps getting lost and was given up",
          context: { runId: c.runId, chunkNo: c.chunkNo, sweeps: c.sweeps },
        });
        logger.error({ runId: c.runId, chunkNo: c.chunkNo, sweeps: c.sweeps }, "rescore chunk given up");
        continue;
      }
      await tx.execute(sql`update rescore_chunks set enqueued_at = ${realTs(now)}, started_at = null, sweeps = sweeps + 1
        where run_id = ${c.runId} and chunk_no = ${c.chunkNo}`);
      await enqueue(tx, "scoring.jobs", { kind: "rescore_chunk", runId: c.runId, chunkNo: c.chunkNo }, { priority: CHUNK_PRIORITY });
      requeued += 1;
    }
    if (lost.length > 0) logger.warn({ chunks: lost.length, requeued, idle }, "lost rescore chunks swept");
    return requeued;
  });
}

/** Pending pipeline steps whose job is gone (same rule: only when scoring.jobs is idle). */
export async function sweepLostSteps(deps: SweepDeps): Promise<number> {
  const now = clock.realNow();
  const depth = await deps.depth("scoring.jobs");
  if (!depth || depth.ready !== 0 || depth.unacked !== 0) return 0;
  return deps.db.transaction(async (tx) => {
    const lost = await rows<{ runId: string; step: string; kind: string; reason: string }>(tx, sql`
      select s.run_id as "runId", s.step, r.kind_of_revision as kind, r.reason from pipeline_steps s join pipeline_runs r on r.id = s.run_id
      where s.status = 'pending' and s.enqueued_at < ${realTs(now - deps.staleMs)}
      for update of s skip locked`);
    for (const s of lost) {
      await tx.execute(sql`update pipeline_steps set enqueued_at = ${realTs(now)} where run_id = ${s.runId} and step = ${s.step}`);
      const payload = s.step === "normalise"
        ? { kind: "normalise", pipelineRunId: s.runId }
        : { kind: "build_revision", pipelineRunId: s.runId, kindOfRevision: s.kind, reason: s.reason };
      await enqueue(tx, "scoring.jobs", payload, { priority: STEP_PRIORITY });
    }
    if (lost.length > 0) logger.warn({ steps: lost.length }, "lost pipeline steps re-enqueued");
    return lost.length;
  });
}

/**
 * A waiting normalise step goes back on the queue once its shifts look complete (it re-checks everything itself).
 * One that can never complete (more sheets than the closed intake promised) or has waited past the limit fails with
 * an ops.alert instead of looping for ever; POST /admin/pipeline/:id/retry puts it back (audit F5).
 */
export async function wakeWaitingSteps(db: NodePgDatabase, stepWaitLimitMs: number): Promise<number> {
  return db.transaction(async (tx) => {
    const now = clock.realNow();
    const waiting = await rows<{ runId: string; keyVersions: KeyVersions; waitedMs: number | null }>(tx, sql`
      select s.run_id as "runId", r.key_versions as "keyVersions",
        (extract(epoch from (${realTs(now)} - s.waiting_since)) * 1000)::bigint::float8 as "waitedMs"
      from pipeline_steps s join pipeline_runs r on r.id = s.run_id
      where s.status = 'waiting' and s.step = 'normalise'
      for update of s skip locked`);
    let woken = 0;
    for (const w of waiting) {
      const blockers = await completenessBlockers(tx, w.keyVersions);
      const verdict = waitVerdict({
        complete: blockers.length === 0, overshoot: blockers.some((b) => b.overshoot === true), waitedMs: w.waitedMs ?? 0, limitMs: stepWaitLimitMs,
      });
      if (verdict === "keep") continue;
      if (verdict === "wake") {
        await tx.execute(sql`update pipeline_steps set status = 'pending', enqueued_at = ${realTs(now)}
          where run_id = ${w.runId} and step = 'normalise'`);
        await enqueue(tx, "scoring.jobs", { kind: "normalise", pipelineRunId: w.runId }, { priority: STEP_PRIORITY });
        woken += 1;
        continue;
      }
      const why = verdict === "overshoot" ? "more sheets arrived than the closed intake promised" : `waited longer than ${Math.round(stepWaitLimitMs / 1000)} s`;
      const detail = blockers.map((b) => b.detail).join("; ");
      await failRun(tx, w.runId, "normalise", `gave up waiting (${why}): ${detail}`);
      await emit(tx, "ops.alert", 1, w.runId, {
        code: "PIPELINE_STEP_WAITING", severity: "critical", message: "a scoring pipeline step cannot complete: the response set does not match the closed intake",
        context: { pipelineRunId: w.runId, step: "normalise", reason: verdict, detail },
      });
    }
    return woken;
  });
}

/** Everything the worker does on its tick; each part is safe with several workers ticking at once. */
export async function workerTick(deps: SweepDeps): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await maybeStartFinalPipeline(tx);
  });
  await wakeWaitingSteps(deps.db, deps.stepWaitLimitMs);
  await sweepLostChunks(deps);
  await sweepLostSteps(deps);
}

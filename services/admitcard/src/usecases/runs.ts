import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { clock, conflict, currentTraceId, emit, enqueue, type Tx } from "@ph/platform";

const BULK_PRIORITY = 1;
const ENQUEUE_CHUNK = 500;

interface JobRow extends Record<string, unknown> {
  candidate_id: string;
  card_version: number;
}

/** A run is finished when none of its jobs is pending. Called wherever a job closes and when a run starts. */
export async function completeFinishedRuns(tx: Tx): Promise<void> {
  await tx.execute(sql`
    update card_runs set status = 'completed', completed_at = ${clock.iso()}
    where status = 'running'
      and not exists (select 1 from card_jobs j where j.run_id = card_runs.run_id and j.status = 'pending')`);
}

function isRunningRunViolation(err: unknown): boolean {
  const own = err as { constraint?: string; cause?: { constraint?: string } };
  return own.constraint === "uq_card_runs_one_running" || own.cause?.constraint === "uq_card_runs_one_running";
}

async function activeRunId(tx: Tx): Promise<string | null> {
  const { rows } = await tx.execute<{ run_id: string }>(sql`select run_id from card_runs where status = 'running' limit 1`);
  return rows[0]?.run_id ?? null;
}

/**
 * Candidates that have a seat and a photo projection, no pending job, and no valid card built from their current
 * seat and photo versions. The next card version is one above everything already issued or planned for them.
 */
async function insertBulkJobs(tx: Tx, runId: string): Promise<JobRow[]> {
  const result = await tx.execute<JobRow>(sql`
    insert into card_jobs (candidate_id, card_version, reason, priority, run_id, status, trace_id)
    select c.candidate_id, coalesce(m.v, 0) + 1, 'bulk', ${BULK_PRIORITY}, ${runId}::uuid, 'pending', ${currentTraceId()}
    from candidates c
    join seats s on s.candidate_id = c.candidate_id
    left join (
      select candidate_id, max(version) as v
      from (select candidate_id, version from admit_cards union all select candidate_id, card_version from card_jobs) x
      group by candidate_id
    ) m on m.candidate_id = c.candidate_id
    where not exists (
        select 1 from admit_cards a
        where a.candidate_id = c.candidate_id and a.status = 'valid'
          and a.assignment_version = s.assignment_version and a.photo_version = c.photo_version)
      and not exists (select 1 from card_jobs j where j.candidate_id = c.candidate_id and j.status = 'pending')
    order by c.candidate_id
    returning candidate_id, card_version`);
  return result.rows;
}

/**
 * One transaction: the run row, one job row per candidate that needs a card, one outbox job per row, and
 * admitcard.run.started. A second call while a run is in progress gets 409 with the active run id.
 */
export async function startRun(db: NodePgDatabase): Promise<{ runId: string; total: number }> {
  const runId = randomUUID();
  try {
    return await db.transaction(async (tx) => {
      await completeFinishedRuns(tx);
      const active = await activeRunId(tx);
      if (active !== null) throw conflict("RUN_ACTIVE", "an admit card run is already in progress", [{ runId: active }]);
      await tx.execute(sql`insert into card_runs (run_id, total, status, started_at) values (${runId}::uuid, 0, 'running', ${clock.iso()})`);
      const jobs = await insertBulkJobs(tx, runId);
      for (let i = 0; i < jobs.length; i += ENQUEUE_CHUNK) {
        await Promise.all(
          jobs.slice(i, i + ENQUEUE_CHUNK).map((j) =>
            enqueue(tx, "admitcard.generate", { candidateId: j.candidate_id, cardVersion: j.card_version }, { priority: BULK_PRIORITY }),
          ),
        );
      }
      await tx.execute(sql`update card_runs set total = ${jobs.length} where run_id = ${runId}::uuid`);
      await emit(tx, "admitcard.run.started", 1, runId, { runId, total: jobs.length });
      await completeFinishedRuns(tx);
      return { runId, total: jobs.length };
    });
  } catch (err) {
    if (!isRunningRunViolation(err)) throw err;
    const { rows } = await db.execute<{ run_id: string }>(sql`select run_id from card_runs where status = 'running' limit 1`);
    throw conflict("RUN_ACTIVE", "an admit card run is already in progress", rows[0] ? [{ runId: rows[0].run_id }] : []);
  }
}

export interface RunView {
  runId: string;
  total: number;
  done: number;
  pending: number;
  status: "running" | "completed";
}

const RUN_VIEW_SQL = sql`
  select r.run_id, r.total, r.status,
         count(*) filter (where j.status = 'done')::int as done,
         count(*) filter (where j.status = 'pending')::int as pending
  from card_runs r left join card_jobs j on j.run_id = r.run_id`;

interface RunRow extends Record<string, unknown> {
  run_id: string;
  total: number;
  status: "running" | "completed";
  done: number;
  pending: number;
}

const toView = (r: RunRow): RunView => ({ runId: r.run_id, total: r.total, done: r.done, pending: r.pending, status: r.pending === 0 ? "completed" : "running" });

export async function getRun(db: NodePgDatabase, runId: string): Promise<RunView | null> {
  const { rows } = await db.execute<RunRow>(sql`${RUN_VIEW_SQL} where r.run_id = ${runId}::uuid group by r.run_id`);
  return rows[0] ? toView(rows[0]) : null;
}

export async function listRuns(db: NodePgDatabase): Promise<RunView[]> {
  const { rows } = await db.execute<RunRow>(sql`${RUN_VIEW_SQL} group by r.run_id order by r.started_at desc limit 100`);
  return rows.map(toView);
}

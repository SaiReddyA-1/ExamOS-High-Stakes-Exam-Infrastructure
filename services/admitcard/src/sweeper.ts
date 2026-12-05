import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { enqueue, logger, withTrace, type Config } from "@ph/platform";
import { isLostJob, type QueueDepth } from "./domain/card.js";
import { queueDepth } from "./queue-depth.js";
import { completeFinishedRuns } from "./usecases/runs.js";

const BATCH = 500;

interface PendingRow extends Record<string, unknown> {
  candidate_id: string;
  card_version: number;
  priority: number;
  trace_id: string;
  attempts: number;
  since_enqueued: number;
  since_started: number | null;
}

async function recentlyFinished(db: NodePgDatabase, staleSeconds: number): Promise<boolean> {
  const { rows } = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from card_jobs where done_at > now() - make_interval(secs => ${staleSeconds}) limit 1) x`);
  return (rows[0]?.n ?? 0) > 0;
}

async function resendLost(db: NodePgDatabase, staleSeconds: number, depth: QueueDepth): Promise<number> {
  const outbox = await db.execute<{ n: number }>(sql`select count(*)::int as n from (select 1 from outbox where kind = 'job' and published_at is null limit 1) x`);
  const outboxJobsUnpublished = (outbox.rows[0]?.n ?? 0) > 0;
  const recentProgress = await recentlyFinished(db, staleSeconds);
  let requeued = 0;
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<PendingRow>(sql`
      select candidate_id, card_version, priority, trace_id, attempts,
             extract(epoch from (now() - enqueued_at))::float8 as since_enqueued,
             extract(epoch from (now() - started_at))::float8 as since_started
      from card_jobs
      where status = 'pending' and enqueued_at < now() - make_interval(secs => ${staleSeconds})
      order by enqueued_at
      limit ${BATCH}
      for update skip locked`);
    for (const row of rows) {
      const lost = isLostJob(
        { secondsSinceEnqueued: row.since_enqueued, secondsSinceStarted: row.since_started, attempts: row.attempts },
        { depth, outboxJobsUnpublished, recentProgress, staleSeconds },
      );
      if (!lost) continue;
      await tx.execute(sql`update card_jobs set enqueued_at = now(), started_at = null where candidate_id = ${row.candidate_id} and card_version = ${row.card_version}`);
      await withTrace(row.trace_id, () =>
        enqueue(tx, "admitcard.generate", { candidateId: row.candidate_id, cardVersion: row.card_version }, { priority: row.priority }),
      );
      requeued += 1;
    }
  });
  return requeued;
}

/**
 * One sweep. The database is the truth and the queue only delivers, so a job is sent again only when it is lost
 * (see isLostJob). Everything here is real time: a business clock advance in a scenario changes nothing.
 */
export async function sweepOnce(db: NodePgDatabase, config: Config, staleSeconds: number): Promise<void> {
  await db.transaction((tx) => completeFinishedRuns(tx));
  const stale = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from card_jobs where status = 'pending' and enqueued_at < now() - make_interval(secs => ${staleSeconds}) limit 1) x`);
  if ((stale.rows[0]?.n ?? 0) === 0) return;
  const depth = await queueDepth(config, "admitcard.generate");
  const requeued = await resendLost(db, staleSeconds, depth);
  if (requeued > 0) logger.warn({ requeued, ready: depth.ready, unacked: depth.unacked }, "lost card jobs sent again");
}

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { logger, type Config } from "@ph/platform";
import type { Channel } from "./domain/message.js";
import { queueDepth } from "./queue-depth.js";
import { enqueueDeliveries, type DeliveryRef } from "./usecases/transitions.js";

const BATCH = 500;
const QUEUE: Record<Channel, string> = { sms: "notify.sms", whatsapp: "notify.whatsapp" };

async function anyUnpublishedJob(db: NodePgDatabase): Promise<boolean> {
  const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from (select 1 from outbox where kind = 'job' and published_at is null limit 1) x`);
  return (rows[0]?.n ?? 0) > 0;
}

async function recentProgress(db: NodePgDatabase, staleSeconds: number): Promise<boolean> {
  const { rows } = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from deliveries where sending_at > now() - make_interval(secs => ${staleSeconds}) limit 1) x`);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * The database is the truth and the queue only delivers, so a job that got lost (broker lost the message, a
 * dead-lettered job) is sent again. All times here are real time. A `sending` row nobody touched for the whole
 * window is sent again (the job takes it over and asks the vendor first). A `queued` row is sent again only when
 * the queue is empty, nothing is waiting in the outbox and no worker has started anything lately: a long
 * backlog is not loss.
 */
export async function sweepOnce(db: NodePgDatabase, config: Config, staleSeconds: number): Promise<void> {
  const stuck = await db.transaction(async (tx) => {
    const { rows } = await tx.execute<DeliveryRef>(sql`
      with stale as (
        select delivery_id from deliveries
        where status = 'sending' and sending_at < now() - make_interval(secs => ${staleSeconds})
        order by sending_at limit ${BATCH} for update skip locked)
      update deliveries d set sending_at = now() from stale where d.delivery_id = stale.delivery_id
      returning d.delivery_id, d.channel, d.priority`);
    await enqueueDeliveries(tx, rows);
    return rows.length;
  });
  if (stuck > 0) logger.warn({ stuck }, "sending deliveries sent to the queue again");
  await resendQueued(db, config, staleSeconds);
}

async function resendQueued(db: NodePgDatabase, config: Config, staleSeconds: number): Promise<void> {
  const stale = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from deliveries where status = 'queued' and enqueued_at < now() - make_interval(secs => ${staleSeconds}) limit 1) x`);
  if ((stale.rows[0]?.n ?? 0) === 0) return;
  if ((await anyUnpublishedJob(db)) || (await recentProgress(db, staleSeconds))) return;
  const depths = await Promise.all((Object.keys(QUEUE) as Channel[]).map(async (c) => ({ channel: c, depth: await queueDepth(config, QUEUE[c]) })));
  const quiet = depths.filter((d) => d.depth.ready === 0 && d.depth.unacked === 0).map((d) => d.channel);
  if (quiet.length === 0) return;
  const resent = await db.transaction(async (tx) => {
    const { rows } = await tx.execute<DeliveryRef>(sql`
      with stale as (
        select delivery_id from deliveries
        where status = 'queued' and channel in (${sql.join(quiet.map((c) => sql`${c}`), sql`, `)})
          and enqueued_at < now() - make_interval(secs => ${staleSeconds})
        order by enqueued_at limit ${BATCH} for update skip locked)
      update deliveries d set enqueued_at = now() from stale where d.delivery_id = stale.delivery_id
      returning d.delivery_id, d.channel, d.priority`);
    await enqueueDeliveries(tx, rows);
    return rows.length;
  });
  if (resent > 0) logger.warn({ resent }, "queued deliveries sent to the queue again");
}

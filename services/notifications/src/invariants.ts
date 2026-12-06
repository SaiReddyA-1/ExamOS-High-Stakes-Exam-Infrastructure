import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { SelfCheck } from "@ph/platform";

const SAMPLE = 5;

interface Counted {
  checked: number;
  violations: number;
  sample: unknown[];
}

async function count(db: NodePgDatabase, query: ReturnType<typeof sql>): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(query);
  return Number(rows[0]?.n ?? 0);
}

/** INV9: never two deliveries on one channel for a notification, never two notifications for one subject. */
async function noDuplicates(db: NodePgDatabase): Promise<{ channel: Counted; subject: Counted }> {
  const deliveries = await count(db, sql`select count(*)::int as n from deliveries`);
  const dupChannel = await db.execute<{ notification_id: string; channel: string }>(sql`
    select notification_id, channel from deliveries group by notification_id, channel having count(*) > 1 limit ${SAMPLE}`);
  const notes = await count(db, sql`select count(*)::int as n from notifications`);
  const dupSubject = await db.execute<{ candidate_id: string; kind: string }>(sql`
    select candidate_id, kind from notifications group by candidate_id, kind, ref having count(*) > 1 limit ${SAMPLE}`);
  return {
    channel: { checked: deliveries, violations: dupChannel.rows.length, sample: dupChannel.rows },
    subject: { checked: notes, violations: dupSubject.rows.length, sample: dupSubject.rows.map((r) => ({ kind: r.kind })) },
  };
}

/** INV9: a delivery that was not confirmed (or failed) has its notification tried on the other channel; nobody is dropped silently. */
async function everyMissOffersOtherChannel(db: NodePgDatabase): Promise<Counted> {
  const checked = await count(db, sql`select count(*)::int as n from deliveries where status in ('unconfirmed', 'failed')`);
  const bad = await db.execute<{ notification_id: string }>(sql`
    select d.notification_id from deliveries d
    where d.status in ('unconfirmed', 'failed')
      and not exists (select 1 from deliveries o where o.notification_id = d.notification_id and o.channel <> d.channel)
    limit ${SAMPLE}`);
  return { checked, violations: bad.rows.length, sample: bad.rows };
}

/** A confirmed delivery was accepted first, and a delivered one has its time. */
async function deliveredHaveHistory(db: NodePgDatabase): Promise<Counted> {
  const checked = await count(db, sql`select count(*)::int as n from deliveries where status = 'delivered'`);
  const bad = await db.execute<{ delivery_id: string }>(sql`
    select delivery_id from deliveries where status = 'delivered' and (accepted_at is null or delivered_at is null) limit ${SAMPLE}`);
  return { checked, violations: bad.rows.length, sample: bad.rows };
}

export function notificationChecks(db: NodePgDatabase): () => Promise<SelfCheck[]> {
  return async () => {
    const dup = await noDuplicates(db);
    const fallback = await everyMissOffersOtherChannel(db);
    const history = await deliveredHaveHistory(db);
    const make = (name: string, c: Counted): SelfCheck => ({ id: "INV9", name, ok: c.violations === 0, ...c });
    return [
      make("At most one delivery per notification and channel", dup.channel),
      make("At most one notification per candidate, kind and subject", dup.subject),
      make("Every unconfirmed or failed delivery has the other channel tried", fallback),
      make("Every delivered message was accepted and has a delivery time", history),
    ];
  };
}

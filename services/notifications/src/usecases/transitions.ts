import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { clock, emit, enqueue, logger, type Tx } from "@ph/platform";
import { jobQueueFor } from "../domain/plan.js";
import type { Channel } from "../domain/message.js";

export interface DeliveryRef extends Record<string, unknown> {
  delivery_id: string;
  channel: Channel;
  priority: number;
}

/** Puts one job per delivery in the outbox, in the caller's transaction (the delivery row commits with its job). */
export async function enqueueDeliveries(tx: Tx, rows: DeliveryRef[]): Promise<void> {
  for (const row of rows) await enqueue(tx, jobQueueFor(row.channel), { deliveryId: row.delivery_id }, { priority: row.priority });
}

interface FromRow extends Record<string, unknown> {
  notification_id: string;
  channel: Channel;
  priority: number;
}

/**
 * The other channel for each of these notifications, unless one exists already (the unique key makes a second
 * one impossible, so a repeat of the timeout or a late failure creates nothing). Returns how many were created.
 */
export async function createFallbacks(tx: Tx, from: FromRow[]): Promise<number> {
  if (from.length === 0) return 0;
  const json = JSON.stringify(from.map((r) => ({ n: r.notification_id, c: r.channel, p: r.priority })));
  const { rows } = await tx.execute<DeliveryRef>(sql`
    insert into deliveries (delivery_id, notification_id, channel, status, client_ref, priority)
    select id, (r->>'n')::uuid, case r->>'c' when 'sms' then 'whatsapp' else 'sms' end, 'queued', id::text, (r->>'p')::int
    from (select gen_random_uuid() as id, r from jsonb_array_elements(${json}::jsonb) r) x
    on conflict (notification_id, channel) do nothing
    returning delivery_id, channel, priority`);
  await enqueueDeliveries(tx, rows);
  return rows.length;
}

/** The vendor took the message: remember when, and when to give up waiting for the confirmation (both business time). */
export async function recordAccepted(db: NodePgDatabase, deliveryId: string, timeoutMs: number, pollAfterSeconds: number): Promise<boolean> {
  const now = clock.iso();
  const { rows } = await db.execute(sql`
    update deliveries
    set status = 'accepted', accepted_at = ${now}::timestamptz,
        confirm_by = ${now}::timestamptz + make_interval(secs => ${timeoutMs / 1000}),
        next_poll_at = now() + make_interval(secs => ${pollAfterSeconds})
    where delivery_id = ${deliveryId} and status = 'sending'
    returning delivery_id`);
  return rows.length > 0;
}

/**
 * Delivered, by receipt or by status query. A late confirmation after the timeout still counts. The first
 * transition emits notification.delivered; a repeat finds no row to change and emits nothing.
 */
export async function markDelivered(db: NodePgDatabase, clientRef: string): Promise<boolean> {
  const now = clock.iso();
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ notification_id: string; candidate_id: string; kind: string; channel: Channel }>(sql`
      update deliveries d
      set status = 'delivered', delivered_at = ${now}::timestamptz, accepted_at = coalesce(d.accepted_at, ${now}::timestamptz)
      from notifications n
      where n.notification_id = d.notification_id and d.client_ref = ${clientRef} and d.status in ('sending', 'accepted', 'unconfirmed')
      returning n.notification_id, n.candidate_id, n.kind, d.channel`);
    const row = rows[0];
    if (!row) return false;
    await emit(tx, "notification.delivered", 1, row.candidate_id, {
      notificationId: row.notification_id, candidateId: row.candidate_id, kind: row.kind, channel: row.channel,
    });
    return true;
  });
}

/** A definite failure on this channel: mark it and try the other one. */
export async function markFailed(db: NodePgDatabase, deliveryId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<FromRow>(sql`
      update deliveries set status = 'failed'
      where delivery_id = ${deliveryId} and status in ('queued', 'sending', 'accepted')
      returning notification_id, channel, priority`);
    const created = await createFallbacks(tx, rows);
    if (rows.length > 0) logger.warn({ deliveryId, fallbackCreated: created }, "delivery failed");
  });
}

/** The vendor refused the call (nothing was sent): the delivery can be claimed again. */
export async function releaseForRetry(db: NodePgDatabase, deliveryId: string): Promise<void> {
  await db.execute(sql`update deliveries set status = 'queued', enqueued_at = now() where delivery_id = ${deliveryId} and status = 'sending'`);
}

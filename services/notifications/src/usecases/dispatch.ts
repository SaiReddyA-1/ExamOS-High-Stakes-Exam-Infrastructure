import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { logger } from "@ph/platform";
import { enqueueDeliveries, type DeliveryRef } from "./transitions.js";

const MAX_ROUNDS = 20;

/**
 * Gives every notification that has no delivery yet its primary delivery (WhatsApp if the candidate opted in, else
 * SMS) and a job, in one transaction per round. Selected candidates and reissue notices go first. A notification
 * whose candidate has no contact yet is left alone and picked up once the contact arrives.
 */
export async function dispatchNew(db: NodePgDatabase, batch: number): Promise<number> {
  let created = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const rows = await db.transaction(async (tx) => {
      const { rows: made } = await tx.execute<DeliveryRef>(sql`
        with picked as (
          select n.notification_id, n.priority, c.whatsapp_opt_in
          from notifications n join contacts c on c.candidate_id = n.candidate_id
          where not exists (select 1 from deliveries d where d.notification_id = n.notification_id)
          order by n.priority desc, n.seq
          limit ${batch}
          for update of n skip locked)
        insert into deliveries (delivery_id, notification_id, channel, status, client_ref, priority)
        select id, notification_id, case when whatsapp_opt_in then 'whatsapp' else 'sms' end, 'queued', id::text, priority
        from (select gen_random_uuid() as id, * from picked) p
        on conflict (notification_id, channel) do nothing
        returning delivery_id, channel, priority`);
      await enqueueDeliveries(tx, made);
      return made.length;
    });
    created += rows;
    if (rows < batch) break;
  }
  if (created > 0) logger.info({ created }, "deliveries created");
  return created;
}

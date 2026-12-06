import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { clock, logger } from "@ph/platform";
import type { Channel } from "../domain/message.js";
import { createFallbacks } from "./transitions.js";

const BATCH = 1000;

/**
 * Business-time tick: an accepted delivery whose confirmation did not come by `confirm_by` becomes `unconfirmed`,
 * and the notification gets a delivery on the other channel if it has none. The first channel is never tried again.
 */
export async function expireUnconfirmed(db: NodePgDatabase): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ notification_id: string; channel: Channel; priority: number }>(sql`
        with due as (
          select delivery_id from deliveries
          where status = 'accepted' and confirm_by <= ${clock.iso()}::timestamptz
          order by confirm_by limit ${BATCH} for update skip locked)
        update deliveries d set status = 'unconfirmed' from due where d.delivery_id = due.delivery_id
        returning d.notification_id, d.channel, d.priority`);
      await createFallbacks(tx, rows);
      return rows.length;
    });
    total += n;
    if (n < BATCH) break;
  }
  if (total > 0) logger.info({ unconfirmed: total }, "deliveries not confirmed in time");
  return total;
}

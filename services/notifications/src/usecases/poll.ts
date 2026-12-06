import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { logger } from "@ph/platform";
import type { Channel } from "../domain/message.js";
import type { VendorClient } from "../vendor/client.js";
import { markDelivered } from "./transitions.js";

const BATCH = 200;
const PARALLEL = 10;

interface Due extends Record<string, unknown> {
  client_ref: string;
  channel: Channel;
}

/**
 * Asks the vendor about accepted deliveries whose receipt has not come (at most once per `afterSeconds` of real time
 * each). A receipt that never arrives is not a failure: the answer "accepted" changes nothing.
 */
export async function pollAccepted(db: NodePgDatabase, vendor: VendorClient, afterSeconds: number): Promise<number> {
  const { rows } = await db.execute<Due>(sql`
    with due as (
      select delivery_id from deliveries
      where status = 'accepted' and next_poll_at <= now()
      order by next_poll_at limit ${BATCH} for update skip locked)
    update deliveries d set next_poll_at = now() + make_interval(secs => ${afterSeconds})
    from due where d.delivery_id = due.delivery_id
    returning d.client_ref, d.channel`);
  let delivered = 0;
  for (let i = 0; i < rows.length; i += PARALLEL) {
    const results = await Promise.all(
      rows.slice(i, i + PARALLEL).map(async (row) => {
        const answer = await vendor.query(row.channel, row.client_ref);
        return answer.kind === "found" && answer.status === "delivered" ? markDelivered(db, row.client_ref) : false;
      }),
    );
    delivered += results.filter(Boolean).length;
  }
  if (delivered > 0) logger.info({ delivered }, "deliveries confirmed by status query");
  return delivered;
}

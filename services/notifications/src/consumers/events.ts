import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { AdmitcardIssuedV1Schema, ApplicationConfirmedSchema, ResultRevisionApprovedSchema, type Envelope } from "@ph/contracts";
import { handleOnce, logger, PermanentError, type Tx } from "@ph/platform";
import { URGENT_PRIORITY } from "../domain/plan.js";

const CONSUMER = "notifications";

async function onApplicationConfirmed(tx: Tx, env: Envelope): Promise<void> {
  const p = ApplicationConfirmedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into contacts (candidate_id, phone, whatsapp_opt_in) values (${p.candidateId}, ${p.phone}, ${p.whatsappOptIn})
    on conflict (candidate_id) do update set phone = excluded.phone, whatsapp_opt_in = excluded.whatsapp_opt_in`);
}

/** The approved revision is stored as a plan; the tick turns it into notifications when its publish minute arrives. */
async function onRevisionApproved(tx: Tx, env: Envelope): Promise<void> {
  const p = ResultRevisionApprovedSchema.parse(env.payload);
  await tx.execute(sql`
    insert into revision_plans (revision_no, kind, publish_at, snapshot_key, snapshot_sha256, snapshot_count)
    values (${p.revisionNo}, ${p.kind}, ${p.publishAt}::timestamptz, ${p.snapshot.objectKey}, ${p.snapshot.sha256}, ${p.snapshot.count})
    on conflict (revision_no) do nothing`);
}

/** A new card after a move or a photo change is one notification. A bulk card is not announced (PLAN Q19). */
async function onAdmitcardIssued(tx: Tx, env: Envelope): Promise<void> {
  const p = AdmitcardIssuedV1Schema.parse(env.payload);
  if (p.reason === "bulk") return;
  await tx.execute(sql`
    insert into notifications (candidate_id, kind, ref, priority) values (${p.candidateId}, 'admit_card_reissued', ${p.cardId}, ${URGENT_PRIORITY})
    on conflict (candidate_id, kind, ref) do nothing`);
}

/** One handler for the whole notifications.events row: dispatch on the type, each through handleOnce. */
export function eventHandler(db: NodePgDatabase): (env: Envelope) => Promise<void> {
  return async (env) => {
    const apply = async (fn: (tx: Tx, e: Envelope) => Promise<void>): Promise<void> => {
      await handleOnce(db, `${CONSUMER}.${env.type}`, env, (tx) => fn(tx, env));
    };
    if (env.type === "application.confirmed") return apply(onApplicationConfirmed);
    if (env.type === "result.revision.approved") return apply(onRevisionApproved);
    if (env.type === "admitcard.issued") return apply(onAdmitcardIssued);
    // Department webhooks are built in a later package; the event is acknowledged so it does not sit in the queue.
    if (env.type === "selection.changed") {
      logger.debug({ eventId: env.id }, "selection.changed ignored for now");
      return;
    }
    throw new PermanentError(`notifications does not handle ${env.type}`);
  };
}

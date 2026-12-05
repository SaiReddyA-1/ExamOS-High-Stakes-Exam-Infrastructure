import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ApplicationConfirmed, Envelope } from "@ph/contracts";
import { handleOnce, logger } from "@ph/platform";

export const CONSUMER = "allocation.application-confirmed";

/**
 * Projects the fields the allocation rule reads (audit L6: no name, date of birth or phone).
 * Confirmation is final, so a second fact for the same candidate changes nothing.
 */
export async function onApplicationConfirmed(db: NodePgDatabase, env: Envelope): Promise<void> {
  const p = env.payload as ApplicationConfirmed;
  const outcome = await handleOnce(db, CONSUMER, env, async (tx) => {
    await tx.execute(sql`
      insert into applicants (candidate_id, district_prefs, need_ground, need_scribe, applied_at)
      values (${p.candidateId}, ${sql.param(p.districtPrefs)}::text[], ${p.needs.groundFloor}, ${p.needs.scribe}, ${p.appliedAt}::timestamptz)
      on conflict (candidate_id) do nothing`);
  });
  logger.info({ candidateId: p.candidateId, outcome }, "applicant projected");
}

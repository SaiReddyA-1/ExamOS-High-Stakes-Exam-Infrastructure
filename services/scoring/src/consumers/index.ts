import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ApplicationConfirmed, Envelope, IntakeClosed, SheetRead } from "@ph/contracts";
import { PermanentError, handleOnce, logger, type Tx } from "@ph/platform";
import { one } from "../db/client.js";
import { keyHeads } from "../db/keys.js";
import { lockShift } from "../db/locks.js";
import { candidates } from "../db/schema.js";
import { scoreAgainst } from "../db/scores.js";
import { maybeStartFinalPipeline } from "../usecases/pipeline.js";

// Types in scoring's row of EVENT_SUBSCRIPTIONS that wave 1 receives and deliberately does nothing with
// (objections, refunds, review holds and flags arrive with P2-D). Acked, not dead-lettered.
const IGNORED_IN_WAVE_1 = new Set([
  "objection.fee.paid",
  "refund.completed",
  "sheet.review.required",
  "sheet.review.resolved",
  "sheet.quarantined",
  "sheet.flagged",
]);

/** Only the date of birth and post preferences are kept (audit L6): ranking and selection need nothing else. */
async function onApplicationConfirmed(tx: Tx, p: ApplicationConfirmed): Promise<void> {
  await tx.insert(candidates).values({ candidateId: p.candidateId, dob: p.dob, postPrefs: p.postPrefs }).onConflictDoNothing();
}

function isActiveCandidateConflict(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const c = e.cause ?? e;
  return c.code === "23505" && c.constraint === "uq_responses_active_candidate";
}

/**
 * Upsert by readVersion (an older or repeated reading changes nothing), then score against every published key
 * version of the shift. The shared shift lock orders this against a new key version's chunk cut.
 */
async function onSheetRead(tx: Tx, p: SheetRead): Promise<void> {
  await lockShift(tx, p.shiftId, "shared");
  let applied: { sheetId: string } | undefined;
  try {
    applied = await one<{ sheetId: string }>(tx, sql`
      insert into responses (sheet_id, candidate_id, shift_id, answers, image_key, image_sha256, read_version, source)
      values (${p.sheetId}, ${p.candidateId}, ${p.shiftId}, ${p.answers}, ${p.objectKey}, ${p.sha256}, ${p.readVersion}, ${p.source})
      on conflict (sheet_id) do update set candidate_id = excluded.candidate_id, shift_id = excluded.shift_id,
        answers = excluded.answers, image_key = excluded.image_key, image_sha256 = excluded.image_sha256,
        read_version = excluded.read_version, source = excluded.source
      where responses.read_version < excluded.read_version
      returning sheet_id as "sheetId"`);
  } catch (err) {
    // Scanning keeps one scoreable sheet per candidate, so a second active sheet is a defect to look at, not to retry.
    if (isActiveCandidateConflict(err)) throw new PermanentError(`candidate ${p.candidateId} already has another active sheet`);
    throw err;
  }
  if (!applied) {
    logger.info({ sheetId: p.sheetId, readVersion: p.readVersion }, "older or repeated reading ignored");
    return;
  }
  const response = { sheetId: p.sheetId, shiftId: p.shiftId, answers: p.answers, readVersion: p.readVersion };
  for (const head of await keyHeads(tx, p.shiftId)) await scoreAgainst(tx, head, [response], "newer");
}

async function onIntakeClosed(tx: Tx, p: IntakeClosed): Promise<void> {
  await tx.execute(sql`
    insert into intake_closed (shift_id, scoreable, sheet_set_hash) values (${p.shiftId}, ${p.scoreableSheets}, ${p.sheetSetHash})
    on conflict (shift_id) do update set scoreable = excluded.scoreable, sheet_set_hash = excluded.sheet_set_hash`);
  logger.info({ shiftId: p.shiftId, scoreable: p.scoreableSheets }, "intake closed recorded");
  await maybeStartFinalPipeline(tx);
}

const HANDLERS: Record<string, (tx: Tx, payload: never) => Promise<void>> = {
  "application.confirmed": onApplicationConfirmed,
  "sheet.read": onSheetRead,
  "intake.closed": onIntakeClosed,
  "rescore.completed": async (tx) => {
    await maybeStartFinalPipeline(tx);
  },
};

/** The one handler for scoring.events: dispatch on type, each through the inbox. */
export function eventHandler(db: NodePgDatabase): (env: Envelope) => Promise<void> {
  return async (env) => {
    if (IGNORED_IN_WAVE_1.has(env.type)) return;
    const handler = HANDLERS[env.type];
    if (!handler) throw new PermanentError(`scoring has no handler for ${env.type}`);
    await handleOnce(db, `scoring.${env.type}`, env, (tx) => handler(tx, env.payload as never));
  };
}

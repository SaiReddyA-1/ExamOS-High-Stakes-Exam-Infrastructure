import { sql } from "drizzle-orm";
import { formatHundredths } from "../domain/decimal.js";
import { score } from "../domain/score.js";
import { rows, type Db } from "./client.js";
import { keyItems, type KeyHead } from "./keys.js";
import { scores } from "./schema.js";

export interface ResponseToScore {
  sheetId: string;
  shiftId: string;
  answers: string;
  readVersion: number;
}

const INSERT_BATCH = 5_000;

function scoreRows(head: KeyHead, items: Awaited<ReturnType<typeof keyItems>>, responses: readonly ResponseToScore[]) {
  return responses.map((r) => {
    const s = score(r.answers, items, head.marking);
    return {
      sheetId: r.sheetId,
      shiftId: r.shiftId,
      keyVersion: head.version,
      readVersion: r.readVersion,
      raw: formatHundredths(s.rawHundredths),
      correct: s.correct,
      wrong: s.wrong,
      blank: s.blank,
      dropped: s.dropped,
    };
  });
}

/**
 * Scores responses against one key version. `mode: "missing"` inserts only scores that do not exist yet (rescore
 * chunks and gap-fill: a redelivered chunk changes nothing). `mode: "newer"` also replaces a score computed from an
 * older reading of the same sheet (a re-keyed sheet), and never a newer one.
 */
export async function scoreAgainst(tx: Db, head: KeyHead, responses: readonly ResponseToScore[], mode: "missing" | "newer"): Promise<number> {
  if (responses.length === 0) return 0;
  const items = await keyItems(tx, head);
  const values = scoreRows(head, items, responses);
  let written = 0;
  for (let i = 0; i < values.length; i += INSERT_BATCH) {
    const batch = values.slice(i, i + INSERT_BATCH);
    const insert = tx.insert(scores).values(batch);
    const done =
      mode === "missing"
        ? await insert.onConflictDoNothing().returning({ sheetId: scores.sheetId })
        : await insert
            .onConflictDoUpdate({
              target: [scores.sheetId, scores.keyVersion],
              set: {
                readVersion: sql`excluded.read_version`,
                raw: sql`excluded.raw`,
                correct: sql`excluded.correct`,
                wrong: sql`excluded.wrong`,
                blank: sql`excluded.blank`,
                dropped: sql`excluded.dropped`,
              },
              setWhere: sql`${scores.readVersion} < excluded.read_version`,
            })
            .returning({ sheetId: scores.sheetId });
    written += done.length;
  }
  return written;
}

/** Active responses of a shift that have no score at the given key version (the gap-fill set). */
export async function unscoredResponses(tx: Db, shiftId: string, keyVersion: number): Promise<ResponseToScore[]> {
  return rows<ResponseToScore & Record<string, unknown>>(tx, sql`
    select r.sheet_id as "sheetId", r.shift_id as "shiftId", r.answers, r.read_version as "readVersion"
    from responses r
    where r.shift_id = ${shiftId} and r.status = 'active'
      and not exists (select 1 from scores s where s.sheet_id = r.sheet_id and s.key_version = ${keyVersion})`);
}

/** Scores every active response of the shift that lacks a score at this key version. Returns how many were written. */
export async function gapFill(tx: Db, head: KeyHead): Promise<number> {
  const missing = await unscoredResponses(tx, head.shiftId, head.version);
  return scoreAgainst(tx, head, missing, "missing");
}

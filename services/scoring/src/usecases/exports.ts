import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { SHIFT_IDS, type ShiftId } from "@ph/contracts";
import { badRequest, notFound } from "@ph/platform";
import { one, rows } from "../db/client.js";

function encodeCursor(sheetId: string, keyVersion: number): string {
  return Buffer.from(JSON.stringify([sheetId, keyVersion]), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): [string, number] {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value) && typeof value[0] === "string" && Number.isInteger(value[1])) return [value[0], value[1] as number];
  } catch {
    // fall through
  }
  throw badRequest("BAD_CURSOR", "cursor is not valid");
}

interface ScoreItem extends Record<string, unknown> {
  sheetId: string;
  candidateId: string;
  shiftId: ShiftId;
  keyVersion: number;
  raw: string;
  correct: number;
  wrong: number;
  blank: number;
  dropped: number;
}

/** B6 export: every score row, sorted by sheetId (code unit order) then key version, keyset paging. */
export async function scoresPage(
  db: NodePgDatabase,
  q: { shiftId?: ShiftId | undefined; keyVersion?: number | undefined; cursor?: string | undefined; limit: number },
): Promise<{ items: ScoreItem[]; nextCursor: string | null }> {
  const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
  const found = await rows<ScoreItem>(db, sql`
    select s.sheet_id as "sheetId", r.candidate_id as "candidateId", s.shift_id as "shiftId", s.key_version as "keyVersion",
      s.raw::text as raw, s.correct, s.wrong, s.blank, s.dropped
    from scores s join responses r on r.sheet_id = s.sheet_id
    where (${q.shiftId ?? null}::text is null or s.shift_id = ${q.shiftId ?? null})
      and (${q.keyVersion ?? null}::int is null or s.key_version = ${q.keyVersion ?? null})
      and (${after === null}::boolean or s.sheet_id collate "C" > ${after?.[0] ?? ""}
           or (s.sheet_id = ${after?.[0] ?? ""} and s.key_version > ${after?.[1] ?? 0}))
    order by s.sheet_id collate "C", s.key_version
    limit ${q.limit + 1}`);
  const items = found.slice(0, q.limit);
  const last = items[items.length - 1];
  return { items, nextCursor: found.length > q.limit && last ? encodeCursor(last.sheetId, last.keyVersion) : null };
}

/** B6 export: the stored parameters of one normalisation version, as 6-place decimal strings. */
export async function normalisationVersion(db: NodePgDatabase, version: number) {
  const v = await one<{ reason: string; keyVersions: Record<string, number>; mean: string; sd: string }>(db, sql`
    select reason, key_versions as "keyVersions", overall_mean::text as mean, overall_sd::text as sd
    from normalisation_versions where version = ${version}`);
  if (!v) throw notFound("NORMALISATION_VERSION_NOT_FOUND", "no such normalisation version");
  const params = await rows<{ shiftId: string; mean: string; sd: string; n: number }>(db, sql`
    select shift_id as "shiftId", mean::text as mean, sd::text as sd, n from normalisation_shift_params
    where version = ${version} order by shift_id`);
  return {
    version,
    reason: v.reason,
    keyVersions: v.keyVersions,
    overall: { mean: v.mean, sd: v.sd },
    // Records keyed by the shift enum are exhaustive (integration decision 7): a shift outside this version has n 0.
    shifts: Object.fromEntries(SHIFT_IDS.map((s) => {
      const p = params.find((x) => x.shiftId === s);
      return [s, p ? { mean: p.mean, sd: p.sd, n: p.n } : { mean: "0.000000", sd: "0.000000", n: 0 }];
    })),
  };
}

const entryColumns = sql`e.candidate_id as "candidateId", e.shift_id as "shiftId", e.sheet_id as "sheetId", e.key_version as "keyVersion",
  e.normalisation_version as "normalisationVersion", e.raw::text as raw, e.normalised::text as normalised,
  e.correct, e.wrong, e.blank, e.dropped, e.rank, e.selected_post as "selectedPost", e.explanation`;

/**
 * Controller only (B4): the candidate's entry in the newest built revision with its explanation; before any
 * revision includes them, the score at the latest key version of their shift.
 */
export async function candidateMarks(db: NodePgDatabase, candidateId: string): Promise<Record<string, unknown>> {
  const entry = await one<Record<string, unknown>>(db, sql`
    select ${entryColumns}, e.revision_no as "revisionNo" from result_entries e
    join result_revisions v on v.revision_no = e.revision_no and v.status in ('draft', 'approved')
    where e.candidate_id = ${candidateId} order by e.revision_no desc limit 1`);
  if (entry) return entry;
  const score = await one<Record<string, unknown>>(db, sql`
    select r.candidate_id as "candidateId", r.shift_id as "shiftId", r.sheet_id as "sheetId", s.key_version as "keyVersion",
      null::int as "normalisationVersion", s.raw::text as raw, null::text as normalised, s.correct, s.wrong, s.blank, s.dropped,
      null::int as rank, null::text as "selectedPost", null::jsonb as explanation, null::int as "revisionNo"
    from responses r join scores s on s.sheet_id = r.sheet_id
    where r.candidate_id = ${candidateId} and r.status = 'active'
    order by s.key_version desc limit 1`);
  if (!score) throw notFound("CANDIDATE_NOT_FOUND", "no marks for this candidate");
  return score;
}

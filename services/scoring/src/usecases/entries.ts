import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ShiftId, SnapshotEntry } from "@ph/contracts";
import { RetryableError } from "@ph/platform";
import { rows, type Db } from "../db/client.js";
import { RuleError } from "../domain/errors.js";
import { keyData, keyHead } from "../db/keys.js";
import { formatHundredths, parseHundredths } from "../domain/decimal.js";
import { explain, explainNewEntrant, isChanged, type EntryMarks, type KeyVersionData, type NormalisationContext } from "../domain/explain.js";
import { rankEntries } from "../domain/rank.js";
import type { KeyVersions, RevisionKind } from "./pipeline.js";

interface SourceRow extends Record<string, unknown> {
  candidateId: string;
  shiftId: ShiftId;
  sheetId: string;
  imageSha256: string;
  answers: string;
  keyVersion: number;
  raw: string;
  correct: number;
  wrong: number;
  blank: number;
  dropped: number;
  normalised: string | null;
  dob: string | null;
}

interface PreviousRow extends Record<string, unknown> {
  candidateId: string;
  shiftId: string;
  sheetId: string;
  keyVersion: number;
  normalisationVersion: number | null;
  raw: string;
  normalised: string | null;
  rank: number | null;
}

export interface BuildPlan {
  revisionNo: number;
  kind: RevisionKind;
  keyVersions: KeyVersions;
  normalisationVersion: number | null;
  /** the approved revision the entries are diffed against (null when nothing is approved yet) */
  baseRevision: number | null;
}

const common = sql`r.image_sha256 as "imageSha256", r.answers, s.key_version as "keyVersion", s.raw::text as raw,
  s.correct, s.wrong, s.blank, s.dropped, c.dob::text as dob`;

/** Provisional: every active response scored at the run's key versions; final: the frozen normalised population. */
async function sourceRows(db: Db, plan: BuildPlan): Promise<SourceRow[]> {
  if (plan.normalisationVersion === null) {
    return rows<SourceRow>(db, sql`
      select r.candidate_id as "candidateId", r.shift_id as "shiftId", r.sheet_id as "sheetId", ${common}, null::text as normalised
      from responses r
      join jsonb_each_text(${JSON.stringify(plan.keyVersions)}::jsonb) kv on kv.key = r.shift_id
      join scores s on s.sheet_id = r.sheet_id and s.key_version = kv.value::int
      left join candidates c on c.candidate_id = r.candidate_id
      where r.status = 'active'`);
  }
  const found = await rows<SourceRow & { frozenRaw: string; active: boolean | null; scored: boolean }>(db, sql`
    select nm.candidate_id as "candidateId", nm.shift_id as "shiftId", nm.sheet_id as "sheetId", r.image_sha256 as "imageSha256", r.answers,
      s.key_version as "keyVersion", s.raw::text as raw, s.correct, s.wrong, s.blank, s.dropped, c.dob::text as dob,
      nm.normalised::text as normalised, nm.raw::text as "frozenRaw", (r.status = 'active') as active, (s.sheet_id is not null) as scored
    from normalised_marks nm
    left join scores s on s.sheet_id = nm.sheet_id and s.key_version = nm.key_version
    left join responses r on r.sheet_id = nm.sheet_id
    left join candidates c on c.candidate_id = nm.candidate_id
    where nm.version = ${plan.normalisationVersion}`);
  // INV5 (audit F4): an entry must be the score its normalised mark was computed from. A later reading that rewrote a
  // score or retired a response makes the stored normalisation stale: fail loudly instead of mixing the two.
  const drifted = found.filter((f) => !f.scored || f.active !== true || f.frozenRaw !== f.raw);
  if (drifted.length > 0) {
    throw new RuleError("SCORES_CHANGED", `${drifted.length} scores changed after normalisation v${plan.normalisationVersion} (first sheet ${drifted[0]?.sheetId}); normalise again`);
  }
  return found;
}

async function previousRows(db: Db, revisionNo: number): Promise<Map<string, PreviousRow>> {
  const found = await rows<PreviousRow>(db, sql`
    select candidate_id as "candidateId", shift_id as "shiftId", sheet_id as "sheetId", key_version as "keyVersion",
      normalisation_version as "normalisationVersion", raw::text as raw, normalised::text as normalised, rank
    from result_entries where revision_no = ${revisionNo}`);
  return new Map(found.map((r) => [r.candidateId, r]));
}

/** Key versions and normalisation parameters, each loaded once per build. */
function makeLookups(db: Db) {
  const keys = new Map<string, Promise<KeyVersionData>>();
  const norms = new Map<string, Promise<NormalisationContext | null>>();
  return {
    key(shiftId: string, version: number): Promise<KeyVersionData> {
      const id = `${shiftId}:${version}`;
      if (!keys.has(id)) {
        keys.set(id, keyHead(db, shiftId, version).then((head) => {
          if (!head) throw new Error(`key ${id} is missing`);
          return keyData(db, head);
        }));
      }
      return keys.get(id) as Promise<KeyVersionData>;
    },
    norm(version: number | null, shiftId: string): Promise<NormalisationContext | null> {
      if (version === null) return Promise.resolve(null);
      const id = `${version}:${shiftId}`;
      if (!norms.has(id)) norms.set(id, loadNorm(db, version, shiftId));
      return norms.get(id) as Promise<NormalisationContext | null>;
    },
  };
}

async function loadNorm(db: Db, version: number, shiftId: string): Promise<NormalisationContext | null> {
  const found = await rows<{ mean: string; sd: string; overallMean: string; overallSd: string }>(db, sql`
    select p.mean::text as mean, p.sd::text as sd, v.overall_mean::text as "overallMean", v.overall_sd::text as "overallSd"
    from normalisation_versions v join normalisation_shift_params p on p.version = v.version
    where v.version = ${version} and p.shift_id = ${shiftId}`);
  const p = found[0];
  return p ? { version, shiftId, shift: { mean: p.mean, sd: p.sd }, overall: { mean: p.overallMean, sd: p.overallSd } } : null;
}

function ranksFor(plan: BuildPlan, source: readonly SourceRow[]): Map<string, number> {
  if (plan.normalisationVersion === null) return new Map();
  const missing = source.filter((s) => s.dob === null).map((s) => s.candidateId);
  if (missing.length > 0) {
    throw new RetryableError(`prerequisite: date of birth missing for ${missing.length} candidates (first ${missing[0]})`);
  }
  return rankEntries(source.map((s) => ({
    candidateId: s.candidateId, normalisedHundredths: parseHundredths(s.normalised ?? "0"), wrong: s.wrong, dob: s.dob as string,
  })));
}

const toMarks = (r: { sheetId: string; keyVersion: number; raw: string; normalised: string | null; rank: number | null }, normVersion: number | null): EntryMarks => ({
  sheetId: r.sheetId,
  keyVersion: r.keyVersion,
  normalisationVersion: normVersion,
  rawHundredths: parseHundredths(r.raw),
  normalisedHundredths: r.normalised === null ? null : parseHundredths(r.normalised),
  rank: r.rank,
});

/**
 * Every entry of the revision with its rank (final only), its change flag and, when it changed, the explanation
 * against the last approved revision (what the public already saw): the per-question difference under the two key
 * versions and the normalisation parameters. A candidate who was not in that revision gets an explanation too.
 */
export async function computeEntries(database: NodePgDatabase, plan: BuildPlan): Promise<SnapshotEntry[]> {
  // One snapshot for every read of the build (INV5): a reading committed meanwhile cannot show up half way.
  return database.transaction((db) => computeEntriesIn(db, plan), { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function computeEntriesIn(db: Db, plan: BuildPlan): Promise<SnapshotEntry[]> {
  const source = await sourceRows(db, plan);
  const ranks = ranksFor(plan, source);
  const previousNo = plan.baseRevision;
  const previous = previousNo === null ? new Map<string, PreviousRow>() : await previousRows(db, previousNo);
  const look = makeLookups(db);
  const out: SnapshotEntry[] = [];
  for (const s of source) {
    const rank = ranks.get(s.candidateId) ?? null;
    const after = toMarks({ ...s, rank }, plan.normalisationVersion);
    const prev = previous.get(s.candidateId);
    let changed = previousNo !== null && !prev;
    let explanation: SnapshotEntry["explanation"] = null;
    if (!prev && previousNo !== null) {
      explanation = explainNewEntrant({ previousRevision: previousNo, after, normAfter: await look.norm(plan.normalisationVersion, s.shiftId) });
    }
    if (prev && previousNo !== null) {
      const before = toMarks(prev, prev.normalisationVersion);
      changed = isChanged(before, after);
      if (changed) {
        explanation = explain({
          previousRevision: previousNo, answers: s.answers, before, after,
          keyBefore: await look.key(prev.shiftId, prev.keyVersion), keyAfter: await look.key(s.shiftId, s.keyVersion),
          normBefore: await look.norm(prev.normalisationVersion, prev.shiftId), normAfter: await look.norm(plan.normalisationVersion, s.shiftId),
        });
      }
    }
    out.push({
      candidateId: s.candidateId, shiftId: s.shiftId, sheetId: s.sheetId, imageSha256: s.imageSha256,
      keyVersion: s.keyVersion, normalisationVersion: plan.normalisationVersion,
      raw: formatHundredths(after.rawHundredths), normalised: s.normalised,
      correct: s.correct, wrong: s.wrong, blank: s.blank, dropped: s.dropped,
      rank, selectedPost: null, departmentId: null, changed, explanation,
    });
  }
  return out;
}

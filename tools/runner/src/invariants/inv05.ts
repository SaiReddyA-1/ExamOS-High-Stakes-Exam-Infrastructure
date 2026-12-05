// INV5: every mark traces back to its sheet image, the answer key version and the
// normalisation version that produced it. The runner recomputes marks with the independent
// BigInt oracle from three things it trusts: the answers on the image (object store, shared
// codec), the key content it published itself (ctx.world.keys), and the frozen arithmetic.
// It checks the score export and every snapshot the scenario built, the stored normalisation
// parameters against its own, each normalised mark exactly, and the rank order.
import { scanningApi, scoringApi } from "@ph/contracts";
import type { SnapshotEntry } from "@ph/contracts";
import { expectedNormalised, paramsOf, parseScaled, withinOneMicro } from "@ph/testkit";
import type { Params, ShiftId } from "@ph/testkit";
import { z } from "zod";
import type { Evidence } from "../contract-shapes.js";
import type { ApplicantRecord, KeyRecord, World } from "../world.js";
import type { ScoreRow, SheetRow } from "./inv04.js";
import { cachedAnswers, expectedScore, keyIndex, sampleIds } from "./marks.js";
import type { ImageResult } from "./marks.js";
import { hasEntries, loadSnapshots } from "./snapshots.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export type NormView = z.infer<typeof scoringApi.NormalisationVersionViewSchema>;

// A mark to recompute: a score export row or a snapshot entry.
export interface MarkRow { label: string; sheetId: string; shiftId: ShiftId; keyVersion: number; raw: string; correct: number; wrong: number; blank: number; dropped: number }

export const SAMPLE_MAX = 5000;

export function evaluateMarks(rows: readonly MarkRow[], answers: ReadonlyMap<string, string>, keys: readonly KeyRecord[]): Evidence {
  const index = keyIndex(keys);
  const bad: unknown[] = [];
  let checked = 0;
  for (const r of rows) {
    const a = answers.get(r.sheetId);
    if (a === undefined) continue;
    checked++;
    const key = index.get(`${r.shiftId}|${r.keyVersion}`);
    if (!key) { bad.push({ at: r.label, sheetId: r.sheetId, problem: `key version ${r.shiftId} v${r.keyVersion} was not published by the runner` }); continue; }
    const want = expectedScore(a, key);
    const got = { raw: parseScaled(r.raw, 2), correct: r.correct, wrong: r.wrong, blank: r.blank, dropped: r.dropped };
    if (got.raw !== want.rawHundredths || got.correct !== want.correct || got.wrong !== want.wrong || got.blank !== want.blank || got.dropped !== want.dropped) {
      bad.push({ at: r.label, sheetId: r.sheetId, stored: { ...got, raw: r.raw }, oracle: { ...want, rawHundredths: want.rawHundredths.toString() } });
    }
  }
  return evidence("runner-oracle", "raw marks and counts equal the BigInt oracle (image answers, published key)", checked, bad);
}

export function evaluateImages(results: ReadonlyMap<string, ImageResult>): Evidence {
  const bad: unknown[] = [];
  for (const [sheetId, r] of results) {
    if (r.kind === "missing") bad.push({ sheetId, problem: "image not in the object store" });
    else if (r.kind === "hash-mismatch") bad.push({ sheetId, problem: "image bytes do not hash to the recorded sha256" });
    else if (r.kind === "no-answers") bad.push({ sheetId, problem: `scored, but ${r.reason}` });
  }
  return evidence("object-store", "every scored sheet's image exists and hashes to its recorded sha256", results.size, bad);
}

// Each snapshot entry names a real sheet of that candidate with that image hash, a key
// version, and a normalisation version whenever it has a normalised mark; lines sorted by candidate.
export function evaluateProvenance(revisionNo: number, entries: readonly SnapshotEntry[], sheets: ReadonlyMap<string, SheetRow>): Evidence {
  const bad: unknown[] = [];
  entries.forEach((e, i) => {
    const s = sheets.get(e.sheetId);
    if (!s) bad.push({ revisionNo, candidateId: e.candidateId, problem: "sheet not in the scanning export" });
    else if (s.candidateId !== e.candidateId || s.sha256 !== e.imageSha256 || s.shiftId !== e.shiftId) bad.push({ revisionNo, candidateId: e.candidateId, problem: "sheet, candidate, shift or image hash differs from scanning" });
    if ((e.normalised === null) !== (e.normalisationVersion === null)) bad.push({ revisionNo, candidateId: e.candidateId, problem: "normalised mark without a normalisation version (or the reverse)" });
    const prev = entries[i - 1];
    if (prev && prev.candidateId >= e.candidateId) bad.push({ revisionNo, candidateId: e.candidateId, problem: "snapshot not sorted by candidateId (or a candidate twice)" });
  });
  return evidence("public-api", `revision ${revisionNo} snapshot: provenance of every entry matches the scanning export`, entries.length, bad);
}

const micro = (s: string) => parseScaled(s, 6);

// Stored parameters against the oracle over the population the contract names: released
// sheets of each shift scored at that shift's key version in the normalisation version.
export function evaluateParams(view: NormView, scores: readonly ScoreRow[], released: ReadonlySet<string>, overrides: World["normalisationOverrides"][number] | undefined): Evidence {
  const bad: unknown[] = [];
  const byShift: Partial<Record<ShiftId, bigint[]>> = {};
  for (const [shift, v] of Object.entries(view.keyVersions) as [ShiftId, number][]) {
    byShift[shift] = scores.filter((s) => s.shiftId === shift && s.keyVersion === v && released.has(s.sheetId)).map((s) => parseScaled(s.raw, 2));
  }
  const pooled: bigint[] = [];
  for (const [shift, raws] of Object.entries(byShift) as [ShiftId, bigint[]][]) {
    pooled.push(...raws);
    const stored = view.shifts[shift];
    if (!stored) { bad.push({ version: view.version, shiftId: shift, problem: "no stored parameters for a shift in keyVersions" }); continue; }
    const override = overrides?.[shift];
    if (override) {
      if (stored.mean !== override.mean || stored.sd !== override.sd) bad.push({ version: view.version, shiftId: shift, problem: "stored parameters differ from the override", stored, override });
      continue;
    }
    if (raws.length === 0) { bad.push({ version: view.version, shiftId: shift, problem: "empty population" }); continue; }
    const p = paramsOf(raws);
    if (stored.n !== p.n || !withinOneMicro(p.meanMicro, stored.mean) || !withinOneMicro(p.sdMicro, stored.sd)) {
      bad.push({ version: view.version, shiftId: shift, stored, oracle: { n: p.n, meanMicro: p.meanMicro.toString(), sdMicro: p.sdMicro.toString() } });
    }
  }
  if (pooled.length > 0) {
    const o = paramsOf(pooled);
    if (!withinOneMicro(o.meanMicro, view.overall.mean) || !withinOneMicro(o.sdMicro, view.overall.sd)) {
      bad.push({ version: view.version, shiftId: "overall", stored: view.overall, oracle: { meanMicro: o.meanMicro.toString(), sdMicro: o.sdMicro.toString() } });
    }
  }
  return evidence("runner-oracle", `normalisation v${view.version}: stored parameters within 1 unit of the 6th place of the oracle`, Object.keys(byShift).length, bad);
}

// Each normalised mark from the STORED parameters, one division, one rounding: exact.
export function evaluateNormalised(revisionNo: number, entries: readonly SnapshotEntry[], views: ReadonlyMap<number, NormView>, mustCoverAll = false): Evidence {
  const bad: unknown[] = [];
  let checked = 0;
  for (const e of entries) {
    if (e.normalised === null || e.normalisationVersion === null) continue;
    const view = views.get(e.normalisationVersion);
    const shift = view?.shifts[e.shiftId];
    if (!view || !shift) { bad.push({ revisionNo, candidateId: e.candidateId, problem: `normalisation v${e.normalisationVersion} or its ${e.shiftId} parameters not found` }); continue; }
    checked++;
    const sp: Params = { meanMicro: micro(shift.mean), sdMicro: micro(shift.sd) };
    const op: Params = { meanMicro: micro(view.overall.mean), sdMicro: micro(view.overall.sd) };
    const want = expectedNormalised(parseScaled(e.raw, 2), sp, op);
    if (parseScaled(e.normalised, 2) !== want) bad.push({ revisionNo, candidateId: e.candidateId, stored: e.normalised, oracleHundredths: want.toString() });
  }
  return evidence("runner-oracle", `revision ${revisionNo}: normalised marks equal the oracle from the stored parameters`, checked, bad, mustCoverAll ? entries.length : undefined);
}

// Rank: normalised descending, wrong ascending, date of birth ascending, candidateId ascending.
export function evaluateRanks(revisionNo: number, entries: readonly SnapshotEntry[], applicants: Readonly<Record<string, ApplicantRecord>>, mustCoverAll = false): Evidence {
  const ranked = entries.filter((e) => e.rank !== null && e.normalised !== null);
  const bad: unknown[] = [];
  if (ranked.some((e) => !applicants[e.candidateId])) return evidence("runner-oracle", `revision ${revisionNo}: rank order`, 0, [], mustCoverAll ? entries.length : undefined);
  const dob = (id: string) => (applicants[id] as ApplicantRecord).dob;
  const sorted = [...ranked].sort((a, b) => {
    const na = parseScaled(a.normalised as string, 2);
    const nb = parseScaled(b.normalised as string, 2);
    if (na !== nb) return na > nb ? -1 : 1;
    if (a.wrong !== b.wrong) return a.wrong - b.wrong;
    if (dob(a.candidateId) !== dob(b.candidateId)) return dob(a.candidateId) < dob(b.candidateId) ? -1 : 1;
    return a.candidateId < b.candidateId ? -1 : 1;
  });
  sorted.forEach((e, i) => { if (e.rank !== i + 1) bad.push({ revisionNo, candidateId: e.candidateId, rank: e.rank, expected: i + 1 }); });
  return evidence("runner-oracle", `revision ${revisionNo}: rank follows normalised, wrong, date of birth, candidateId`, ranked.length, bad, mustCoverAll ? entries.length : undefined);
}

// A final (or correction) revision is built after the final keys: every entry must carry a normalised mark,
// the normalisation version and a rank, and be built on the latest key version the runner published as
// final for its shift. The entries cannot vouch for themselves (an entry on an old key is consistent with itself).
export function evaluateFinalRevision(revisionNo: number, entries: readonly SnapshotEntry[], keys: readonly KeyRecord[]): Evidence {
  const latest: Partial<Record<ShiftId, number>> = {};
  for (const k of keys) if (k.final && k.keyVersion > (latest[k.shiftId] ?? 0)) latest[k.shiftId] = k.keyVersion;
  const bad: unknown[] = [];
  for (const e of entries) {
    const want = latest[e.shiftId];
    if (e.normalised === null || e.normalisationVersion === null || e.rank === null) bad.push({ revisionNo, candidateId: e.candidateId, problem: "final revision entry without a normalised mark, normalisation version or rank" });
    else if (want !== undefined && e.keyVersion !== want) bad.push({ revisionNo, candidateId: e.candidateId, problem: `built on key version ${e.keyVersion}, the latest final key for ${e.shiftId} is ${want}` });
    else if (want === undefined) bad.push({ revisionNo, candidateId: e.candidateId, problem: `the runner published no final key for ${e.shiftId}` });
  }
  return evidence("runner-oracle", `revision ${revisionNo}: every entry normalised, ranked and on the latest final key`, entries.length, bad, entries.length > 0 ? entries.length : 1);
}

async function loadImages(env: CheckEnv, sheetIds: readonly string[], sheets: ReadonlyMap<string, SheetRow>): Promise<Map<string, ImageResult>> {
  const out = new Map<string, ImageResult>();
  for (let i = 0; i < sheetIds.length; i += 32) {
    const chunk = sheetIds.slice(i, i + 32);
    const results = await Promise.all(chunk.map((id) => {
      const s = sheets.get(id);
      return s ? cachedAnswers(env.s3, env.world, id, s.sha256) : Promise.resolve<ImageResult>({ kind: "missing" });
    }));
    chunk.forEach((id, j) => out.set(id, results[j] as ImageResult));
  }
  return out;
}

const scoreRow = (s: ScoreRow): MarkRow => ({ ...s, label: "scores export" });
const entryRow = (n: number) => (e: SnapshotEntry): MarkRow => ({ ...e, label: `revision ${n}` });

export async function checkInv5(env: CheckEnv): Promise<CheckOutput> {
  const blockers: string[] = [];
  let sheetsList: SheetRow[];
  let scores: ScoreRow[];
  try {
    sheetsList = z.array(scanningApi.SheetExportItemSchema).parse(await env.api.scanning.sheets());
    scores = z.array(scoringApi.ScoreExportItemSchema).parse(await env.api.scoring.scores());
  } catch (err) {
    return { evidence: [], blockers: [`exports: ${errorText(err)}`] };
  }
  const sheets = new Map(sheetsList.map((s) => [s.sheetId, s]));
  const snaps = await loadSnapshots(env.s3, env.world);
  const ev: Evidence[] = [];
  const snapEvidence = evidence("object-store", "snapshot files of the revisions the scenario built exist and parse", snaps.length,
    snaps.map((s) => ("missing" in s ? { revisionNo: s.revisionNo, problem: "snapshot file missing" } : "error" in s ? { revisionNo: s.revisionNo, problem: s.error } : null))
      .filter((x) => x !== null));
  ev.push(snapEvidence);
  const withEntries = snaps.filter(hasEntries);
  const rows = [...scores.map(scoreRow), ...withEntries.flatMap((s) => s.entries.map(entryRow(s.revisionNo)))];
  const ids = sampleIds([...new Set(rows.map((r) => r.sheetId))], SAMPLE_MAX, "inv5");
  const images = await loadImages(env, ids, sheets);
  const answers = new Map([...images].flatMap(([id, r]) => (r.kind === "answers" ? [[id, r.answers] as const] : [])));
  ev.push(evaluateImages(images));
  // Without the keys the scenario published there is nothing independent to score against.
  if (env.world.keys.length > 0) ev.push(evaluateMarks(rows, answers, env.world.keys));
  const released = new Set(sheetsList.filter((s) => s.status === "released").map((s) => s.sheetId));
  const views = new Map<number, NormView>();
  for (const v of new Set(withEntries.flatMap((s) => s.entries.map((e) => e.normalisationVersion)).filter((v): v is number => v !== null))) {
    try {
      const view = scoringApi.NormalisationVersionViewSchema.parse(await env.api.scoring.normalisation(v));
      views.set(v, view);
      ev.push(evaluateParams(view, scores, released, env.world.normalisationOverrides[v]));
    } catch (err) {
      blockers.push(`normalisation v${v}: ${errorText(err)}`);
    }
  }
  for (const s of withEntries) {
    const isFinal = env.world.finalRevisions.includes(s.revisionNo);
    ev.push(evaluateProvenance(s.revisionNo, s.entries, sheets), evaluateNormalised(s.revisionNo, s.entries, views, isFinal), evaluateRanks(s.revisionNo, s.entries, env.world.applicants, isFinal));
    if (isFinal) ev.push(evaluateFinalRevision(s.revisionNo, s.entries, env.world.keys));
  }
  for (const n of env.world.finalRevisions) {
    if (!withEntries.some((s) => s.revisionNo === n)) ev.push(evidence("runner-oracle", `revision ${n}: final revision has a snapshot with entries`, 0, [{ revisionNo: n, problem: "no snapshot entries read for a final revision" }]));
  }
  const out: CheckOutput = { evidence: ev, blockers };
  if (rows.length === 0) out.empty = "no scores or snapshots to recompute";
  if (rows.length > 0 && env.world.keys.length === 0) out.notes = ["the scenario recorded no keys, so marks cannot be recomputed"];
  return out;
}

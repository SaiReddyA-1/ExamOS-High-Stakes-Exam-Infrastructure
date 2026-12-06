// INV7: a published result never changes silently. Every correction is a new numbered
// revision with a reason, and every entry that differs from the previous revision carries an
// explanation that the runner checks against its own recomputation: the before and after
// marks, and exactly the questions whose mark changed for that candidate, with the right delta.
import { lookupApi, scoringApi } from "@ph/contracts";
import type { SnapshotEntry } from "@ph/contracts";
import { z } from "zod";
import type { Evidence } from "../contract-shapes.js";
import type { KeyRecord, World } from "../world.js";
import { cachedAnswers, keyIndex, parseDelta, questionDeltas, sampleIds } from "./marks.js";
import { hasEntries, loadSnapshots } from "./snapshots.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

type RevisionSummary = z.infer<typeof scoringApi.RevisionSummarySchema>;

export function evaluateRevisionList(items: readonly RevisionSummary[], built: readonly number[]): Evidence {
  const bad: unknown[] = [];
  const nos = items.map((r) => r.revisionNo).sort((a, b) => a - b);
  nos.forEach((n, i) => { if (n !== i + 1) bad.push({ problem: "revision numbers are not consecutive from 1", numbers: nos.slice(0, 20) }); });
  for (const r of items) {
    if (r.reason.trim().length === 0) bad.push({ revisionNo: r.revisionNo, problem: "revision without a reason" });
    if (r.status === "approved" && r.publishAt === null) bad.push({ revisionNo: r.revisionNo, problem: "approved revision without publishAt" });
  }
  for (const n of built) if (!nos.includes(n)) bad.push({ revisionNo: n, problem: "revision the scenario built is not listed" });
  return evidence("public-api", "scoring /admin/revisions: numbered from 1 without gaps, each with a reason", items.length, bad.slice(0, 50));
}

// What the candidate sees: marks, rank and selection. A new key or normalisation version that
// leaves all of them equal is not a visible change (marking it changed anyway is allowed).
const differs = (a: SnapshotEntry, b: SnapshotEntry) =>
  a.raw !== b.raw || a.normalised !== b.normalised || a.rank !== b.rank || a.selectedPost !== b.selectedPost;

// Questions whose key item differs between two key versions (another accepted answer, or dropped).
export function keyChangedQuestions(before: KeyRecord, after: KeyRecord): Set<number> {
  const b = new Map(before.items.map((i) => [i.questionNo, i]));
  const out = new Set<number>();
  for (const item of after.items) {
    const old = b.get(item.questionNo);
    if (!old) continue;
    const same = (old.dropped ?? false) === (item.dropped ?? false) && old.accepted.length === item.accepted.length && old.accepted.every((o, i) => o === item.accepted[i]);
    if (!same) out.add(item.questionNo);
  }
  return out;
}

// Questions listed in the explanation: every question whose mark changed, with that change. PLAN R-HD2 also has
// the explanation show each question whose key changed, with the candidate's answer and the mark difference, so
// such a question may be listed when its mark did not change for this candidate, but only with a delta of 0.
// A listed question whose key did not change and whose mark did not change is still a violation.
export function explainProblems(next: SnapshotEntry, prev: SnapshotEntry, answers: string | undefined, keys: ReadonlyMap<string, KeyRecord>): string[] {
  const ex = next.explanation;
  if (!next.changed) return ["entry differs from the previous revision but changed is false"];
  if (!ex) return ["entry differs from the previous revision but has no explanation"];
  const out: string[] = [];
  if (ex.rawBefore !== prev.raw || ex.rawAfter !== next.raw) out.push("explanation raw before or after differs from the snapshots");
  if (ex.normalisedBefore !== prev.normalised || ex.normalisedAfter !== next.normalised) out.push("explanation normalised before or after differs from the snapshots");
  const before = keys.get(`${prev.shiftId}|${prev.keyVersion}`);
  const after = keys.get(`${next.shiftId}|${next.keyVersion}`);
  if (answers === undefined || !before || !after) return out;
  const want = questionDeltas(answers, before, after);
  const listed = new Map(ex.questions.map((q) => [q.questionNo, q.delta]));
  for (const [q, d] of want) {
    const got = listed.get(q);
    if (got === undefined) out.push(`question ${q} changed the mark but is not listed`);
    else if (parseDelta(got) !== d) out.push(`question ${q} delta ${got} differs from the oracle`);
  }
  const keyChanged = keyChangedQuestions(before, after);
  for (const [q, d] of listed) {
    if (want.has(q)) continue;
    if (!keyChanged.has(q)) out.push(`question ${q} is listed but neither its key nor its mark changed`);
    else if (parseDelta(d) !== 0n) out.push(`question ${q} is listed with delta ${d}, but its mark did not change`);
  }
  return out;
}

export function evaluateDiff(prevNo: number, prev: readonly SnapshotEntry[], nextNo: number, next: readonly SnapshotEntry[],
  answers: ReadonlyMap<string, string>, keys: readonly KeyRecord[]): Evidence {
  const index = keyIndex(keys);
  const before = new Map(prev.map((e) => [e.candidateId, e]));
  const after = new Set(next.map((e) => e.candidateId));
  const bad: unknown[] = [];
  for (const e of next) {
    const p = before.get(e.candidateId);
    if (!p) continue;
    if (!differs(e, p)) continue;
    const problems = explainProblems(e, p, answers.get(e.sheetId), index);
    if (e.explanation && e.explanation.previousRevision !== prevNo) problems.push(`explanation names revision ${e.explanation.previousRevision}, previous is ${prevNo}`);
    if (problems.length > 0) bad.push({ revisionNo: nextNo, candidateId: e.candidateId, problems });
  }
  for (const id of before.keys()) if (!after.has(id)) bad.push({ revisionNo: nextNo, candidateId: id, problem: `in revision ${prevNo}, silently missing from revision ${nextNo}` });
  return evidence("runner-oracle", `revision ${prevNo} to ${nextNo}: every changed entry is explained, with the right questions`, next.length, bad);
}

// Lookup shows a candidate every approved revision whose minute has passed (wave 2 service).
async function lookupHistory(env: CheckEnv, latest: readonly SnapshotEntry[], approved: readonly RevisionSummary[], notes: string[], blockers: string[]): Promise<Evidence | null> {
  const ids = sampleIds(latest.map((e) => e.candidateId).filter((id) => env.world.applicants[id]), 20, "inv7");
  const bad: unknown[] = [];
  let checked = 0;
  for (const id of ids) {
    let res;
    try {
      res = await env.api.lookup.lookupResult(id, (env.world.applicants[id] as { dob: string }).dob);
    } catch (err) {
      blockers.push(`lookup: ${errorText(err)}`);
      return null;
    }
    const code = (res.body as { error?: { code?: string } } | null)?.error?.code;
    if (res.status === 404 && code === "ROUTE_NOT_FOUND") { blockers.push("lookup history not checked: the lookup result route answered ROUTE_NOT_FOUND"); return null; }
    const body = lookupApi.LookupResponseSchema.parse(res.body);
    checked++;
    const due = approved.filter((r) => r.publishAt !== null && Date.parse(r.publishAt) <= Date.parse(body.now)).map((r) => r.revisionNo);
    const shown = body.published ? body.revisions.map((r) => r.revisionNo) : [];
    const missing = due.filter((n) => !shown.includes(n));
    if (missing.length > 0) bad.push({ candidateId: id, problem: "approved revisions past their minute not shown", missing });
    if (body.published && body.revisions.some((r) => r.reason.trim().length === 0)) bad.push({ candidateId: id, problem: "revision shown without a reason" });
  }
  return evidence("public-api", "lookup history shows every approved revision past its minute, with its reason", checked, bad);
}

async function sampleAnswers(env: CheckEnv, world: World, entries: readonly SnapshotEntry[]): Promise<Map<string, string>> {
  const bySheet = new Map(entries.map((e) => [e.sheetId, e.imageSha256]));
  const ids = sampleIds([...bySheet.keys()], 5000, "inv7");
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 32) {
    const chunk = ids.slice(i, i + 32);
    const rs = await Promise.all(chunk.map((id) => cachedAnswers(env.s3, world, id, bySheet.get(id) as string)));
    rs.forEach((r, j) => { if (r.kind === "answers") out.set(chunk[j] as string, r.answers); });
  }
  return out;
}

// A published revision never changes: the file's hash at the end equals the hash taken when it was approved.
export function evaluateSnapshotHashes(approvedHashes: Readonly<Record<number, string>>, now: readonly { revisionNo: number; sha256: string }[]): Evidence {
  const bad: unknown[] = [];
  const byNo = new Map(now.map((s) => [s.revisionNo, s.sha256]));
  for (const [no, hash] of Object.entries(approvedHashes)) {
    const current = byNo.get(Number(no));
    if (current === undefined) bad.push({ revisionNo: Number(no), problem: "snapshot of an approved revision could not be read again" });
    else if (current !== hash) bad.push({ revisionNo: Number(no), problem: "snapshot file was rewritten after the revision was approved" });
  }
  return evidence("object-store", "approved revision snapshots are byte for byte what they were when approved", Object.keys(approvedHashes).length, bad);
}

export async function checkInv7(env: CheckEnv): Promise<CheckOutput> {
  const blockers: string[] = [];
  const notes: string[] = [];
  const ev: Evidence[] = [];
  let items: RevisionSummary[] = [];
  try {
    items = scoringApi.RevisionsResponseSchema.parse(await env.api.scoring.revisions()).items;
    ev.push(evaluateRevisionList(items, env.world.revisions));
  } catch (err) {
    blockers.push(`scoring revisions: ${errorText(err)}`);
  }
  const snaps = (await loadSnapshots(env.s3, env.world)).filter(hasEntries);
  if (Object.keys(env.world.snapshotHashes).length > 0) ev.push(evaluateSnapshotHashes(env.world.snapshotHashes, snaps));
  const answers = await sampleAnswers(env, env.world, snaps.flatMap((s) => s.entries));
  for (let i = 1; i < snaps.length; i++) {
    const p = snaps[i - 1] as (typeof snaps)[number];
    const n = snaps[i] as (typeof snaps)[number];
    ev.push(evaluateDiff(p.revisionNo, p.entries, n.revisionNo, n.entries, answers, env.world.keys));
  }
  const latest = snaps[snaps.length - 1];
  if (latest) {
    const h = await lookupHistory(env, latest.entries, items.filter((r) => r.status === "approved"), notes, blockers);
    if (h) ev.push(h);
  }
  const out: CheckOutput = { evidence: ev, blockers, notes };
  if (env.world.revisions.length < 2) out.empty = "fewer than two revisions built, so no change to explain";
  return out;
}

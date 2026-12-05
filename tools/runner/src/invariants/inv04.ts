// INV4: no answer sheet is lost or scored twice, however many times it is uploaded. Three
// independent records are compared: the hub simulator's ledger (what the hub declared and
// sent), scanning's manifest and sheet exports, and scoring's score export, plus the batches
// the runner itself asked for (ctx.world.uploads).
import { scanningApi, scoringApi } from "@ph/contracts";
import { z } from "zod";
import type { Evidence, ShiftId } from "../contract-shapes.js";
import { HttpStatusError } from "../clients/http.js";
import type { UploadRecord } from "../world.js";
import { hubLedger } from "./ledgers.js";
import type { HubLedgerEntry } from "./ledgers.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export type SheetRow = z.infer<typeof scanningApi.SheetExportItemSchema>;
export type ScoreRow = z.infer<typeof scoringApi.ScoreExportItemSchema>;
export type ManifestRow = z.infer<typeof scanningApi.ManifestExportItemSchema>;
export type BatchRow = z.infer<typeof scanningApi.AdminBatchItemSchema>;

export interface ScanState {
  batches: BatchRow[];
  manifests: Map<string, ManifestRow[]>;   // batchId to its manifest
  sheets: SheetRow[];
}

const SHIFTS: ShiftId[] = ["S1", "S2", "S3"];
const key = (batchRef: string, sheetRef: string) => `${batchRef}|${sheetRef}`;

// The hub's own record of each manifest entry against scanning's manifest: same entries, same hashes.
export function evaluateHubVsManifest(ledger: readonly HubLedgerEntry[], scan: ScanState): Evidence {
  // A ledger can hold several lines per entry (declared, sent, cut short, resent); the
  // manifest hash must be one the hub declared for that entry.
  const hub = new Map<string, Set<string>>();
  for (const e of ledger) {
    const k = key(e.batchRef, e.sheetRef);
    hub.set(k, (hub.get(k) ?? new Set<string>()).add(e.sha256));
  }
  const platform = new Map<string, string>();
  const hubBatches = new Set(ledger.map((e) => e.batchRef));
  for (const b of scan.batches) {
    if (!hubBatches.has(b.batchRef)) continue;
    for (const m of scan.manifests.get(b.batchId) ?? []) platform.set(key(b.batchRef, m.sheetRef), m.sha256);
  }
  const bad: unknown[] = [];
  for (const [k, hashes] of hub) {
    const p = platform.get(k);
    if (p === undefined) bad.push({ entry: k, problem: "sent or declared by the hub, not in the scanning manifest" });
    else if (!hashes.has(p)) bad.push({ entry: k, problem: "manifest hash is not one the hub declared" });
  }
  for (const k of platform.keys()) if (!hub.has(k)) bad.push({ entry: k, problem: "in the scanning manifest, never declared by the hub" });
  return evidence("simulator-ledger", "hub ledger entries equal the scanning manifest (stored + rejected + missing = manifest)", hub.size, bad);
}

// The batches the runner asked for exist with one manifest entry per candidate and, when the
// scenario finished every upload, every entry stored.
export function evaluateRequestedBatches(uploads: readonly UploadRecord[], scan: ScanState): Evidence {
  const bad: unknown[] = [];
  for (const u of uploads) {
    const batch = scan.batches.find((b) => b.batchRef === u.batchRef && b.hubId === u.hubId);
    if (!batch) { bad.push({ batchRef: u.batchRef, problem: "batch not found in scanning" }); continue; }
    const manifest = scan.manifests.get(batch.batchId) ?? [];
    if (manifest.length !== u.candidateIds.length) bad.push({ batchRef: u.batchRef, problem: "manifest size differs from the sheets sent", manifest: manifest.length, sent: u.candidateIds.length });
    if (!u.expectComplete) continue;
    const notStored = manifest.filter((m) => m.status !== "stored");
    if (notStored.length > 0) bad.push({ batchRef: u.batchRef, problem: "entries not stored after the upload finished", count: notStored.length, refs: notStored.slice(0, 3).map((m) => m.sheetRef) });
  }
  return evidence("runner-oracle", "batches the runner uploaded: one entry per sheet, all stored when finished", uploads.length, bad);
}

// Each stored manifest entry is exactly one sheet; no image is stored twice; no sheet without an entry.
export function evaluateSheetsVsManifest(scan: ScanState): Evidence {
  const bySha = new Map<string, SheetRow[]>();
  for (const s of scan.sheets) bySha.set(s.sha256, [...(bySha.get(s.sha256) ?? []), s]);
  const stored = new Set<string>();
  const bad: unknown[] = [];
  for (const b of scan.batches) {
    for (const m of scan.manifests.get(b.batchId) ?? []) {
      if (m.status !== "stored") continue;
      stored.add(m.sha256);
      const rows = bySha.get(m.sha256) ?? [];
      if (rows.length === 0) bad.push({ batchRef: b.batchRef, sheetRef: m.sheetRef, problem: "stored entry with no sheet row (lost)" });
    }
  }
  for (const [sha, rows] of bySha) {
    if (rows.length > 1) bad.push({ sha256: sha.slice(0, 12), problem: "same image stored as more than one sheet", sheets: rows.map((r) => r.sheetId) });
    if (!stored.has(sha)) bad.push({ sha256: sha.slice(0, 12), problem: "sheet with no stored manifest entry" });
  }
  return evidence("public-api", "sheets export: one sheet per stored manifest entry, no image twice", scan.sheets.length, bad);
}

export function evaluateReleasedPerCandidate(sheets: readonly SheetRow[], expectedRows?: number): Evidence {
  const seen = new Map<string, string>();
  const bad: unknown[] = [];
  const released = sheets.filter((s) => s.status === "released");
  for (const s of released) {
    if (s.candidateId === null) { bad.push({ sheetId: s.sheetId, problem: "released sheet without a candidate" }); continue; }
    const other = seen.get(s.candidateId);
    if (other !== undefined) bad.push({ candidateId: s.candidateId, sheets: [other, s.sheetId], problem: "two released sheets for one candidate" });
    else seen.set(s.candidateId, s.sheetId);
  }
  return evidence("public-api", "one released sheet per candidate", released.length, bad, expectedRows);
}

// No (sheet, key version) scored twice; at each shift's latest key version every released
// sheet has exactly one score and nothing else is scored.
// `mustScore` is the runner's own list of candidates that must end with one released sheet and one score
// (present candidates whose sheet was uploaded); when given it is the population, `keyedShifts` are the
// shifts the runner published a key for (a missing key at the service is then a violation, not a skip).
export function evaluateScores(
  sheets: readonly SheetRow[], scores: readonly ScoreRow[], latestKey: Partial<Record<ShiftId, number>>,
  mustScore: readonly { candidateId: string; shiftId: ShiftId }[] = [], keyedShifts: readonly ShiftId[] = [],
): Evidence {
  const bad: unknown[] = [];
  for (const shift of keyedShifts) if (latestKey[shift] === undefined) bad.push({ shiftId: shift, problem: "the runner published a key for this shift but scoring reports none" });
  const pairs = new Map<string, number>();
  for (const s of scores) pairs.set(`${s.sheetId}|${s.keyVersion}`, (pairs.get(`${s.sheetId}|${s.keyVersion}`) ?? 0) + 1);
  for (const [k, n] of pairs) if (n > 1) bad.push({ sheetKey: k, scores: n, problem: "scored twice at one key version" });
  const known = new Set(sheets.map((s) => s.sheetId));
  for (const s of scores) if (!known.has(s.sheetId)) bad.push({ sheetId: s.sheetId, problem: "score for a sheet scanning does not have" });
  let checked = 0;
  for (const shift of SHIFTS) {
    const v = latestKey[shift];
    if (v === undefined) continue;
    const released = new Set(sheets.filter((s) => s.shiftId === shift && s.status === "released").map((s) => s.sheetId));
    const scored = new Set(scores.filter((s) => s.shiftId === shift && s.keyVersion === v).map((s) => s.sheetId));
    checked += released.size;
    const missing = [...released].filter((id) => !scored.has(id));
    const extra = [...scored].filter((id) => !released.has(id));
    if (missing.length > 0) bad.push({ shiftId: shift, keyVersion: v, problem: "released sheets with no score at the latest key", count: missing.length, sheets: missing.slice(0, 3) });
    if (extra.length > 0) bad.push({ shiftId: shift, keyVersion: v, problem: "scores for sheets that are not released", count: extra.length, sheets: extra.slice(0, 3) });
  }
  let population = Math.max(checked, scores.length);
  if (mustScore.length > 0) {
    const releasedBy = new Map<string, SheetRow[]>();
    for (const s of sheets) if (s.status === "released" && s.candidateId !== null) releasedBy.set(s.candidateId, [...(releasedBy.get(s.candidateId) ?? []), s]);
    let seen = 0;
    const noSheet: string[] = [];
    const noScore: string[] = [];
    for (const m of mustScore) {
      const rel = releasedBy.get(m.candidateId) ?? [];
      if (rel.length !== 1) { noSheet.push(m.candidateId); continue; }
      const v = latestKey[m.shiftId];
      if (v === undefined) continue;
      const mine = scores.filter((s) => s.sheetId === (rel[0] as SheetRow).sheetId && s.keyVersion === v);
      if (mine.length !== 1) noScore.push(m.candidateId);
      else seen++;
    }
    if (noSheet.length > 0) bad.push({ problem: "present candidates without exactly one released sheet", count: noSheet.length, candidates: noSheet.slice(0, 3) });
    if (noScore.length > 0) bad.push({ problem: "present candidates without exactly one score at the latest key", count: noScore.length, candidates: noScore.slice(0, 3) });
    population = seen;
  }
  return evidence("public-api", "scores export: one score per released sheet at the latest key, none twice", population, bad, mustScore.length > 0 ? mustScore.length : undefined);
}

export async function readScanState(env: CheckEnv): Promise<ScanState> {
  const batches = scanningApi.AdminBatchesResponseSchema.parse(await env.api.scanning.batches()).items;
  const manifests = new Map<string, ManifestRow[]>();
  for (const b of batches) manifests.set(b.batchId, scanningApi.ManifestResponseSchema.parse(await env.api.scanning.manifest(b.batchId)).items);
  const sheets = z.array(scanningApi.SheetExportItemSchema).parse(await env.api.scanning.sheets());
  return { batches, manifests, sheets };
}

// Latest published key version per shift (a shift with no key yet has none).
export async function latestKeyVersions(env: CheckEnv): Promise<Partial<Record<ShiftId, number>>> {
  const out: Partial<Record<ShiftId, number>> = {};
  for (const shift of SHIFTS) {
    try {
      const versions = scoringApi.KeysResponseSchema.parse(await env.api.scoring.keys(shift)).versions;
      if (versions.length > 0) out[shift] = Math.max(...versions.map((v) => v.keyVersion));
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 404) continue;
      throw err;
    }
  }
  return out;
}

export async function checkInv4(env: CheckEnv): Promise<CheckOutput> {
  const blockers: string[] = [];
  const ev: Evidence[] = [];
  let scan: ScanState | null = null;
  try {
    scan = await readScanState(env);
  } catch (err) {
    blockers.push(`scanning exports: ${errorText(err)}`);
  }
  if (scan) {
    try {
      ev.push(evaluateHubVsManifest(await hubLedger(env.sims.hub), scan));
    } catch (err) {
      blockers.push(`hub ledger: ${errorText(err)}`);
    }
    ev.push(evaluateRequestedBatches(env.world.uploads, scan), evaluateSheetsVsManifest(scan), evaluateReleasedPerCandidate(scan.sheets, env.world.mustScore.length > 0 ? env.world.mustScore.length : undefined));
    try {
      const scores = z.array(scoringApi.ScoreExportItemSchema).parse(await env.api.scoring.scores());
      ev.push(evaluateScores(scan.sheets, scores, await latestKeyVersions(env), env.world.mustScore, [...new Set(env.world.keys.map((k) => k.shiftId))]));
    } catch (err) {
      blockers.push(`scoring exports: ${errorText(err)}`);
    }
  }
  const out: CheckOutput = { evidence: ev, blockers };
  if (scan && scan.batches.length === 0 && env.world.uploads.length === 0) {
    out.empty = "no batches uploaded";
    out.blockers = [];   // nothing was uploaded, so a missing scoring export does not matter
  }
  return out;
}

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { SHIFT_IDS, type ShiftId } from "@ph/contracts";
import { HttpError, clock, conflict, emit, logger, notFound } from "@ph/platform";
import { isoText, one, rows } from "../db/client.js";
import { latestKeys } from "../db/keys.js";
import { lockShift } from "../db/locks.js";
import { approvalBlockers } from "../domain/approval.js";
import { createPipelineRun, finalKeyVersionsIfReady, keyVersionsText, type RevisionKind } from "./pipeline.js";

/**
 * POST /admin/revisions: starts the pipeline that builds a draft. A repeat for the same inputs returns the same run
 * (audit D1). Provisional: raw marks at the latest key of every keyed shift. Final: needs every shift final, rescored
 * and its intake closed, and is the same run the automatic trigger starts. Correction belongs to P2-D.
 */
export async function requestRevision(db: NodePgDatabase, kind: RevisionKind, reason: string): Promise<{ runId: string; created: boolean }> {
  if (kind === "correction") throw new HttpError(409, "CORRECTION_NOT_AVAILABLE", "correction revisions arrive with the correction workflow");
  const run = await db.transaction(async (tx) => {
    if (kind === "final") {
      const kv = await finalKeyVersionsIfReady(tx);
      if (!kv) throw conflict("FINAL_NOT_READY", "every shift needs a final key, a completed rescore and a closed intake");
      const text = keyVersionsText(kv);
      return createPipelineRun(tx, { trigger: "controller request", kind, reason, keyVersions: kv, dedupeKey: `final:${text}` });
    }
    const heads = await latestKeys(tx);
    if (heads.length === 0) throw conflict("NO_KEYS", "no shift has a key yet");
    const kv = Object.fromEntries(heads.map((h) => [h.shiftId, h.version]));
    const count = await one<{ n: number }>(tx, sql`select count(*)::int as n from responses where status = 'active'`);
    const dedupeKey = `provisional:${keyVersionsText(kv)}:sheets=${count?.n ?? 0}`;
    return createPipelineRun(tx, { trigger: "controller request", kind, reason, keyVersions: kv, dedupeKey });
  });
  return { runId: run.id, created: run.created };
}

interface RevisionRow extends Record<string, unknown> {
  revisionNo: number;
  kind: RevisionKind;
  reason: string;
  status: "draft" | "approved";
  publishAt: string | null;
  entryCount: number;
  changedCount: number;
  supersedes: number | null;
  keyVersions: Record<string, number>;
  normalisationVersion: number | null;
  snapshotKey: string;
  snapshotSha256: string;
  gateEvidence: unknown;
}

const revisionColumns = sql`revision_no as "revisionNo", kind, reason, status, ${isoText(sql`publish_at`)} as "publishAt",
  entry_count as "entryCount", changed_count as "changedCount", supersedes, key_versions as "keyVersions",
  normalisation_version as "normalisationVersion", snapshot_key as "snapshotKey", snapshot_sha256 as "snapshotSha256",
  gate_evidence as "gateEvidence"`;

/** Built revisions (one still building, or that failed to build, is not one; see GET /admin/pipeline). */
export async function listRevisions(db: NodePgDatabase): Promise<RevisionRow[]> {
  return rows<RevisionRow>(db, sql`select ${revisionColumns} from result_revisions where status in ('draft', 'approved') order by revision_no`);
}

export async function getRevision(db: NodePgDatabase, revisionNo: number): Promise<RevisionRow> {
  const found = await one<RevisionRow>(db, sql`select ${revisionColumns} from result_revisions where revision_no = ${revisionNo} and status in ('draft', 'approved')`);
  if (!found) throw notFound("REVISION_NOT_FOUND", "no such revision");
  return found;
}

/**
 * Approve: compare-and-set draft to approved (a second approve gets 409 ALREADY_APPROVED) with publishAt at least
 * PUBLISH_MIN_LEAD_MS of business time ahead, and result.revision.approved in the same transaction. The full gate
 * (R-CH1) is added by P2-D.
 */
export async function approveRevision(db: NodePgDatabase, revisionNo: number, publishAt: string, minLeadMs: number): Promise<RevisionRow> {
  const at = clock.parseIso(publishAt);
  if (!Number.isFinite(at) || at < clock.now().getTime() + minLeadMs) {
    throw new HttpError(400, "PUBLISH_TOO_SOON", `publishAt must be at least ${Math.round(minLeadMs / 1000)} s ahead of now (${clock.iso()})`);
  }
  return db.transaction(async (tx) => {
    const current = await one<{ status: string }>(tx, sql`select status from result_revisions where revision_no = ${revisionNo} for update`);
    if (!current || current.status === "building" || current.status === "failed") throw notFound("REVISION_NOT_FOUND", "no such revision");
    if (current.status === "approved") throw conflict("ALREADY_APPROVED", "this revision is already approved");
    // Key publishing holds a shift lock exclusively: with the shared locks, no key can appear between the check and the update.
    for (const shift of SHIFT_IDS) await lockShift(tx, shift, "shared");
    const keyed = await one<{ keyVersions: Record<string, number>; baseRevision: number | null }>(tx, sql`
      select key_versions as "keyVersions", base_revision as "baseRevision" from result_revisions where revision_no = ${revisionNo}`);
    const missing = SHIFT_IDS.filter((s) => keyed?.keyVersions[s] === undefined);
    if (missing.length > 0) {
      throw conflict("REVISION_INCOMPLETE", "a revision must cover every shift", missing.map((s) => ({ gate: "key", detail: `${s}: no key in this revision` })));
    }
    const live = await one<{ n: number | null }>(tx, sql`select max(revision_no)::int as n from result_revisions where status = 'approved'`);
    const latestKeyVersions = Object.fromEntries((await latestKeys(tx)).map((h) => [h.shiftId, h.version]));
    const earlier = await rows<{ revisionNo: number; keyVersions: Record<string, number> }>(tx, sql`
      select revision_no as "revisionNo", key_versions as "keyVersions" from result_revisions
      where status in ('draft', 'building') and revision_no > ${live?.n ?? 0} and revision_no < ${revisionNo} order by revision_no`);
    const blockers = approvalBlockers({
      revisionNo, baseRevision: keyed?.baseRevision ?? null, keyVersions: keyed?.keyVersions ?? {}, lastApproved: live?.n ?? null,
      latestKeys: latestKeyVersions,
      liveEarlier: earlier.filter((r) => Object.entries(latestKeyVersions).every(([s, v]) => r.keyVersions[s] === v)).map((r) => r.revisionNo),
    });
    if (blockers.length > 0) throw conflict("REVISION_NOT_APPROVABLE", "this revision cannot be approved now", blockers);
    await tx.execute(sql`update result_revisions set status = 'approved', publish_at = ${publishAt}::timestamptz,
      approved_at = ${clock.iso()}::timestamptz, supersedes = ${live?.n ?? null}
      where revision_no = ${revisionNo} and status = 'draft'`);
    const rev = await one<RevisionRow>(tx, sql`select ${revisionColumns} from result_revisions where revision_no = ${revisionNo}`);
    if (!rev) throw notFound("REVISION_NOT_FOUND", "no such revision");
    await emit(tx, "result.revision.approved", 1, String(revisionNo), {
      revisionNo, kind: rev.kind, reason: rev.reason, publishAt,
      snapshot: { objectKey: rev.snapshotKey, sha256: rev.snapshotSha256, count: rev.entryCount },
      keyVersions: rev.keyVersions as Record<ShiftId, number>,
      normalisationVersion: rev.normalisationVersion, supersedes: rev.supersedes, changedCount: rev.changedCount,
    });
    logger.info({ revisionNo, publishAt }, "revision approved");
    return rev;
  });
}

import { sql } from "drizzle-orm";
import { readSheet, type SheetReadResult } from "@ph/contracts";
import { PermanentError, emit, logger, storage } from "@ph/platform";
import { BUCKET } from "../config.js";
import type { ScanDeps } from "../deps.js";
import { decideIngest, type AttendanceStatus, type IngestDecision } from "../domain/release.js";

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];

interface SheetRow extends Record<string, unknown> {
  sheet_id: string;
  sha256: string;
  object_key: string;
  shift_id: string;
  status: string;
  first_batch_id: string;
  first_sheet_ref: string;
}

/** Advisory lock per candidate: ingest, attendance and review serialise on it, so the release rule has no race. */
export async function lockCandidate(tx: Tx, candidateId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cand:${candidateId}`}))`);
}

/**
 * Job handler for scanning.ingest. Safe to run twice: a sheet that is no longer `stored` is skipped, and the
 * decision commits with its events in one transaction.
 */
export async function ingestSheet(deps: ScanDeps, sheetId: string): Promise<void> {
  const found = await deps.db.execute<SheetRow>(sql`
    select sheet_id, sha256, object_key, shift_id, status, first_batch_id, first_sheet_ref from sheets where sheet_id = ${sheetId}`);
  const sheet = found.rows[0];
  if (!sheet) throw new PermanentError(`ingest job for unknown sheet ${sheetId}`);
  if (sheet.status !== "stored") return;

  const bytes = await storage.getBuffer(BUCKET, sheet.object_key);
  await deps.crashPoint("ingest.after_store");
  const result = readSheet(bytes);

  await deps.db.transaction(async (tx) => {
    const locked = await tx.execute<{ status: string }>(sql`select status from sheets where sheet_id = ${sheetId} for update`);
    if (locked.rows[0]?.status !== "stored") return;
    const candidateId = result.kind === "read" ? result.candidateId : null;
    if (candidateId) await lockCandidate(tx, candidateId);
    const decision = decideIngest(result, candidateId ? await attendanceOf(tx, candidateId) : null, candidateId ? await hasOtherScoreable(tx, candidateId, sheetId) : false);
    await apply(tx, sheet, result, decision);
  });
}

async function attendanceOf(tx: Tx, candidateId: string): Promise<AttendanceStatus | null> {
  const found = await tx.execute<{ status: AttendanceStatus }>(sql`select status from attendance where candidate_id = ${candidateId}`);
  return found.rows[0]?.status ?? null;
}

async function hasOtherScoreable(tx: Tx, candidateId: string, sheetId: string): Promise<boolean> {
  const found = await tx.execute(sql`
    select 1 from sheets
    where candidate_id = ${candidateId} and sheet_id <> ${sheetId} and status in ('read', 'awaiting_attendance', 'released') limit 1`);
  return found.rows.length > 0;
}

async function apply(tx: Tx, sheet: SheetRow, result: SheetReadResult, decision: IngestDecision): Promise<void> {
  if (decision.kind === "quarantine") return quarantine(tx, sheet, decision.reason);
  if (decision.kind === "review") return sendToReview(tx, sheet, decision);
  await tx.execute(sql`
    insert into readings (sheet_id, read_version, source, answers) values (${sheet.sheet_id}, 1, 'machine', ${decision.answers})`);
  const shiftId = result.kind === "read" ? result.shiftId : sheet.shift_id;
  await tx.execute(sql`
    update sheets set status = ${decision.next}, candidate_id = ${decision.candidateId}, shift_id = ${shiftId}, read_version = 1
    where sheet_id = ${sheet.sheet_id}`);
  if (decision.next === "released") {
    await emitRead(tx, { sheetId: sheet.sheet_id, candidateId: decision.candidateId, shiftId, answers: decision.answers, source: "machine", objectKey: sheet.object_key, sha256: sheet.sha256, readVersion: 1 });
  } else if (decision.next === "flagged_absent") {
    await emit(tx, "sheet.flagged", 1, sheet.sheet_id, { sheetId: sheet.sheet_id, candidateId: decision.candidateId, reason: "marked_absent" });
  }
}

export interface ReadPayload {
  sheetId: string;
  candidateId: string;
  shiftId: string;
  answers: string;
  source: "machine" | "manual";
  objectKey: string;
  sha256: string;
  readVersion: number;
}

export async function emitRead(tx: Tx, payload: ReadPayload): Promise<void> {
  await emit(tx, "sheet.read", 1, payload.sheetId, payload);
}

async function quarantine(tx: Tx, sheet: SheetRow, reason: string): Promise<void> {
  await tx.execute(sql`update sheets set status = 'quarantined' where sheet_id = ${sheet.sheet_id}`);
  await tx.execute(sql`
    update manifest_entries set status = 'rejected', reject_reason = 'corrupt' where sheet_id = ${sheet.sheet_id} and status <> 'rejected'`);
  const batch = await tx.execute<{ hub_id: string }>(sql`select hub_id from batches where batch_id = ${sheet.first_batch_id}`);
  const hubId = batch.rows[0]?.hub_id ?? "unknown";
  await emit(tx, "sheet.quarantined", 1, sheet.sheet_id, {
    sheetRef: sheet.first_sheet_ref, batchId: sheet.first_batch_id, hubId, reason: "corrupt",
  });
  await emit(tx, "ops.alert", 1, sheet.sheet_id, {
    code: "SHEET_QUARANTINED",
    severity: "warning",
    message: "a sheet file could not be read and was quarantined",
    context: { batchId: sheet.first_batch_id, hubId, sheetRef: sheet.first_sheet_ref, sheetId: sheet.sheet_id, reason },
  });
  logger.warn({ sheetId: sheet.sheet_id, reason }, "sheet quarantined");
}

async function sendToReview(tx: Tx, sheet: SheetRow, d: Extract<IngestDecision, { kind: "review" }>): Promise<void> {
  const status = d.reason === "conflict" ? "conflict" : "in_review";
  await tx.execute(sql`update sheets set status = ${status}, candidate_id = ${d.candidateId} where sheet_id = ${sheet.sheet_id}`);
  await tx.execute(sql`
    insert into review_items (sheet_id, reason, partial, low_confidence)
    values (${sheet.sheet_id}, ${d.reason}, ${d.partial}, ${JSON.stringify(d.lowConfidence)}::jsonb)`);
  await emit(tx, "sheet.review.required", 1, sheet.sheet_id, {
    sheetId: sheet.sheet_id, candidateId: d.candidateId, shiftId: sheet.shift_id, reason: d.reason,
  });
}

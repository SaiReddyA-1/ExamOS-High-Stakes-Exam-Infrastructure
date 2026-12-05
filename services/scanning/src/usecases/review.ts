import { sql } from "drizzle-orm";
import { conflict, emit, notFound } from "@ph/platform";
import type { scanningApi } from "@ph/contracts";
import type { ScanDeps } from "../deps.js";
import { statusAfterRead, type AttendanceStatus } from "../domain/release.js";
import { emitRead, lockCandidate } from "./ingest-sheet.js";

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];
type Resolve = scanningApi.ResolveSheetRequest;

interface ReviewSheet extends Record<string, unknown> {
  sheet_id: string;
  candidate_id: string | null;
  shift_id: string;
  sha256: string;
  object_key: string;
  read_version: number;
  reason: "unreadable" | "conflict";
  status: "open" | "resolved";
  partial: string | null;
  low_confidence: number[];
}

const SELECT_REVIEW = sql`
  select s.sheet_id, s.candidate_id, s.shift_id, s.sha256, s.object_key, s.read_version,
         r.reason, r.status, r.partial, r.low_confidence
  from review_items r join sheets s on s.sheet_id = r.sheet_id`;

export async function listReviewQueue(deps: ScanDeps, limit = 200): Promise<ReviewSheet[]> {
  const found = await deps.db.execute<ReviewSheet>(sql`${SELECT_REVIEW} where r.status = 'open' order by r.created_at, s.sheet_id limit ${limit}`);
  return found.rows;
}

export async function getReviewSheet(deps: ScanDeps, sheetId: string): Promise<ReviewSheet> {
  const found = await deps.db.execute<ReviewSheet>(sql`${SELECT_REVIEW} where s.sheet_id = ${sheetId}`);
  const row = found.rows[0];
  if (!row) throw notFound("REVIEW_NOT_FOUND", "no such review item");
  return row;
}

/** Resolves an open item once. A keyed answer creates reading version 2 (source manual); a void needs a reason. */
export async function resolveReview(deps: ScanDeps, sheetId: string, body: Resolve, reviewer: string): Promise<{ outcome: "keyed" | "void" }> {
  return deps.db.transaction(async (tx) => {
    const item = await lockOpenItem(tx, sheetId);
    if ("void" in body) {
      await voidSheet(tx, item, body.reason, reviewer);
      return { outcome: "void" as const };
    }
    await keySheet(tx, item, body.answers, reviewer);
    return { outcome: "keyed" as const };
  });
}

async function lockOpenItem(tx: Tx, sheetId: string): Promise<ReviewSheet> {
  const found = await tx.execute<ReviewSheet>(sql`${SELECT_REVIEW} where s.sheet_id = ${sheetId} for update of r`);
  const item = found.rows[0];
  if (!item) throw notFound("REVIEW_NOT_FOUND", "no such review item");
  if (item.status === "resolved") throw conflict("ALREADY_RESOLVED", "this review item is already resolved");
  return item;
}

async function voidSheet(tx: Tx, item: ReviewSheet, reason: string, reviewer: string): Promise<void> {
  await tx.execute(sql`update review_items set status = 'resolved', resolved_by = ${reviewer}, resolution = ${`void: ${reason}`} where sheet_id = ${item.sheet_id}`);
  await tx.execute(sql`update sheets set status = 'void' where sheet_id = ${item.sheet_id}`);
  await emit(tx, "sheet.review.resolved", 1, item.sheet_id, { sheetId: item.sheet_id, outcome: "void", reason });
}

async function keySheet(tx: Tx, item: ReviewSheet, answers: string, reviewer: string): Promise<void> {
  if (!item.candidate_id) throw conflict("CANDIDATE_UNKNOWN", "the sheet carries no candidate id; void it with a reason");
  await lockCandidate(tx, item.candidate_id);
  const other = await tx.execute(sql`
    select 1 from sheets where candidate_id = ${item.candidate_id} and sheet_id <> ${item.sheet_id}
      and status in ('read', 'awaiting_attendance', 'released') limit 1`);
  if (other.rows.length > 0) throw conflict("CANDIDATE_HAS_SHEET", "the candidate already has a scoreable sheet; void this one");
  // Reading 1 is the machine reading, even when the machine could not produce one.
  const version = Math.max(item.read_version, 1) + 1;
  const att = await tx.execute<{ status: AttendanceStatus }>(sql`select status from attendance where candidate_id = ${item.candidate_id}`);
  const next = statusAfterRead(att.rows[0]?.status ?? null);
  await tx.execute(sql`
    insert into readings (sheet_id, read_version, source, answers, reviewer) values (${item.sheet_id}, ${version}, 'manual', ${answers}, ${reviewer})`);
  await tx.execute(sql`update sheets set status = ${next}, read_version = ${version} where sheet_id = ${item.sheet_id}`);
  await tx.execute(sql`update review_items set status = 'resolved', resolved_by = ${reviewer}, resolution = 'keyed' where sheet_id = ${item.sheet_id}`);
  await emit(tx, "sheet.review.resolved", 1, item.sheet_id, { sheetId: item.sheet_id, outcome: "keyed", reason: null });
  if (next === "released") {
    await emitRead(tx, {
      sheetId: item.sheet_id, candidateId: item.candidate_id, shiftId: item.shift_id, answers, source: "manual",
      objectKey: item.object_key, sha256: item.sha256, readVersion: version,
    });
  } else if (next === "flagged_absent") {
    await emit(tx, "sheet.flagged", 1, item.sheet_id, { sheetId: item.sheet_id, candidateId: item.candidate_id, reason: "marked_absent" });
  }
}

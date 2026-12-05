import { sql } from "drizzle-orm";
import type { scanningApi } from "@ph/contracts";
import { notFound } from "@ph/platform";
import type { ScanDeps } from "../deps.js";

type BatchView = scanningApi.BatchView;
type SheetExportItem = scanningApi.SheetExportItem;

export async function batchView(deps: ScanDeps, batchId: string): Promise<BatchView> {
  const batch = await deps.db.execute<{ status: "open" | "complete"; expected: number }>(sql`select status, expected from batches where batch_id = ${batchId}`);
  const b = batch.rows[0];
  if (!b) throw notFound("BATCH_NOT_FOUND", "no such batch");
  const entries = await deps.db.execute<{ sheet_ref: string; status: string; reject_reason: string | null }>(sql`
    select sheet_ref, status, reject_reason from manifest_entries where batch_id = ${batchId} and status <> 'stored' order by sheet_ref`);
  const stored = await deps.db.execute<{ n: number }>(sql`select count(*)::int as n from manifest_entries where batch_id = ${batchId} and status = 'stored'`);
  return {
    status: b.status,
    expected: b.expected,
    stored: stored.rows[0]?.n ?? 0,
    missing: entries.rows.filter((e) => e.status === "missing").map((e) => e.sheet_ref),
    rejected: entries.rows.filter((e) => e.status === "rejected").map((e) => ({ sheetRef: e.sheet_ref, reason: e.reject_reason ?? "rejected" })),
  };
}

export async function listBatches(deps: ScanDeps) {
  const found = await deps.db.execute<{
    batch_id: string; hub_id: string; batch_ref: string; shift_id: "S1" | "S2" | "S3"; status: "open" | "complete"; expected: number; stored: number;
  }>(sql`
    select b.batch_id, b.hub_id, b.batch_ref, b.shift_id, b.status, b.expected,
           (select count(*)::int from manifest_entries e where e.batch_id = b.batch_id and e.status = 'stored') as stored
    from batches b order by b.created_at, b.batch_id limit 1000`);
  return { items: found.rows.map((r) => ({ batchId: r.batch_id, hubId: r.hub_id, batchRef: r.batch_ref, shiftId: r.shift_id, status: r.status, expected: r.expected, stored: r.stored })) };
}

interface SheetRow extends Record<string, unknown> {
  sheet_id: string;
  sha256: string;
  candidate_id: string | null;
  shift_id: "S1" | "S2" | "S3";
  status: SheetExportItem["status"];
  first_batch_id: string;
  first_sheet_ref: string;
  read_version: number;
}

/** Export for the runner: sorted by sheetId, cursor is the last sheetId of the previous page. */
export async function exportSheets(deps: ScanDeps, q: { shiftId?: string; cursor?: string; limit: number }): Promise<{ items: SheetExportItem[]; nextCursor: string | null }> {
  const after = q.cursor ? sql`and sheet_id > ${q.cursor}::uuid` : sql``;
  const shift = q.shiftId ? sql`and shift_id = ${q.shiftId}` : sql``;
  const found = await deps.db.execute<SheetRow>(sql`
    select sheet_id, sha256, candidate_id, shift_id, status, first_batch_id, first_sheet_ref, read_version
    from sheets where true ${after} ${shift} order by sheet_id limit ${q.limit + 1}`);
  const page = found.rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      sheetId: r.sheet_id, sha256: r.sha256, candidateId: r.candidate_id, shiftId: r.shift_id, status: r.status,
      batchId: r.first_batch_id, sheetRef: r.first_sheet_ref, readVersion: r.read_version,
    })),
    nextCursor: found.rows.length > q.limit && last ? last.sheet_id : null,
  };
}

export async function exportManifest(deps: ScanDeps, batchId: string) {
  const found = await deps.db.execute<{ sheet_ref: string; sha256: string; status: "missing" | "stored" | "rejected" }>(sql`
    select sheet_ref, sha256, status from manifest_entries where batch_id = ${batchId} order by sheet_ref`);
  return { items: found.rows.map((r) => ({ sheetRef: r.sheet_ref, sha256: r.sha256, status: r.status })) };
}

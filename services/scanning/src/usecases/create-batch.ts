import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { scanningApi } from "@ph/contracts";
import { conflict, badRequest } from "@ph/platform";
import type { ScanDeps } from "../deps.js";
import { duplicateRefs, manifestHash } from "../domain/manifest.js";

type CreateBatchRequest = scanningApi.CreateBatchRequest;
export interface CreateBatchResult {
  created: boolean;
  batchId: string;
  status: "open" | "complete";
  missing: string[];
}

const INSERT_CHUNK = 2000;

/** One transaction. The unique (hub_id, batch_ref) decides who creates; everyone else compares manifests. */
export async function createBatch(deps: ScanDeps, req: CreateBatchRequest): Promise<CreateBatchResult> {
  const dup = duplicateRefs(req.manifest);
  if (dup.length > 0) throw badRequest("DUPLICATE_SHEET_REF", `sheetRef repeated in the manifest: ${dup[0]}`);
  const tooBig = req.manifest.find((e) => e.size > deps.cfg.MAX_SHEET_BYTES);
  if (tooBig) throw badRequest("SHEET_TOO_LARGE", `${tooBig.sheetRef} is larger than the allowed sheet size`);
  const hash = manifestHash(req.shiftId, req.manifest);

  return deps.db.transaction(async (tx) => {
    const batchId = randomUUID();
    const inserted = await tx.execute<{ batch_id: string }>(sql`
      insert into batches (batch_id, hub_id, batch_ref, shift_id, expected, manifest_hash)
      values (${batchId}, ${req.hubId}, ${req.batchRef}, ${req.shiftId}, ${req.manifest.length}, ${hash})
      on conflict (hub_id, batch_ref) do nothing
      returning batch_id`);
    if (inserted.rows.length === 0) return existingBatch(tx, req, hash);
    for (let i = 0; i < req.manifest.length; i += INSERT_CHUNK) {
      const part = req.manifest.slice(i, i + INSERT_CHUNK).map((e) => ({ ref: e.sheetRef, sha: e.sha256, size: e.size }));
      await tx.execute(sql`
        insert into manifest_entries (batch_id, sheet_ref, sha256, size)
        select ${batchId}::uuid, t.ref, t.sha, t.size
        from jsonb_to_recordset(${JSON.stringify(part)}::jsonb) as t(ref text, sha text, size int)`);
    }
    // A batch with no entries has nothing missing.
    if (req.manifest.length === 0) await tx.execute(sql`update batches set status = 'complete' where batch_id = ${batchId}`);
    return { created: true, batchId, status: req.manifest.length === 0 ? "complete" : "open", missing: req.manifest.map((e) => e.sheetRef).sort() };
  });
}

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];

async function existingBatch(tx: Tx, req: CreateBatchRequest, hash: string): Promise<CreateBatchResult> {
  const found = await tx.execute<{ batch_id: string; manifest_hash: string; status: "open" | "complete" }>(sql`
    select batch_id, manifest_hash, status from batches where hub_id = ${req.hubId} and batch_ref = ${req.batchRef}`);
  const row = found.rows[0];
  if (!row) throw new Error("batch vanished after conflict");
  if (row.manifest_hash !== hash) throw conflict("MANIFEST_MISMATCH", "this hub and batch reference already exist with a different manifest");
  const missing = await tx.execute<{ sheet_ref: string }>(sql`
    select sheet_ref from manifest_entries where batch_id = ${row.batch_id} and status = 'missing' order by sheet_ref`);
  return { created: false, batchId: row.batch_id, status: row.status, missing: missing.rows.map((r) => r.sheet_ref) };
}

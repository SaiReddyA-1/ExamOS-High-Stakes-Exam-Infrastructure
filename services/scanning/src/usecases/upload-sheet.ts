import { createHash, randomUUID } from "node:crypto";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { sql } from "drizzle-orm";
import { HttpError, conflict, emit, enqueue, logger, notFound, storage } from "@ph/platform";
import { BUCKET, INCOMING_PREFIX, sheetKey } from "../config.js";
import type { ScanDeps } from "../deps.js";

export interface UploadInput {
  batchId: string;
  sheetRef: string;
  body: Readable;
  /** the Content-Length header when the client sent one */
  declaredLength: number | undefined;
}

export interface UploadResult {
  status: 200 | 201;
  body: { sheetRef: string; status: "stored" | "rejected" };
}

interface EntryRow extends Record<string, unknown> {
  hub_id: string;
  shift_id: string;
  sha256: string;
  size: number;
  status: "missing" | "stored" | "rejected";
  intake_status: string | null;
}

/** Hashes and counts while the bytes pass; refuses more bytes than the manifest declared. */
class Meter extends Transform {
  bytes = 0;
  private readonly hash = createHash("sha256");
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, done: (err?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) {
      done(new HttpError(413, "SHEET_TOO_LARGE", "body is larger than the manifest size"));
      return;
    }
    this.hash.update(chunk);
    done(null, chunk);
  }
  digest(): string {
    return this.hash.digest("hex");
  }
}

async function loadEntry(deps: ScanDeps, input: UploadInput): Promise<EntryRow> {
  const found = await deps.db.execute<EntryRow>(sql`
    select b.hub_id, b.shift_id, e.sha256, e.size, e.status, i.status as intake_status
    from manifest_entries e
    join batches b on b.batch_id = e.batch_id
    left join intake i on i.shift_id = b.shift_id
    where e.batch_id = ${input.batchId} and e.sheet_ref = ${input.sheetRef}`);
  const row = found.rows[0];
  if (!row) throw notFound("SHEET_NOT_IN_MANIFEST", "no such batch or sheet reference");
  return row;
}

async function refuseUnderBackPressure(deps: ScanDeps): Promise<void> {
  const limit = deps.cfg.INGEST_BACKLOG_LIMIT;
  const found = await deps.db.execute<{ n: number }>(sql`
    select count(*)::int as n from (select 1 from sheets where status = 'stored' limit ${limit + 1}) s`);
  if ((found.rows[0]?.n ?? 0) > limit) {
    const retryAfter = 2 + Math.floor(Math.random() * 9);
    throw new HttpError(503, "INGEST_BUSY", "sheet intake is busy, retry later", { retryAfterSeconds: retryAfter });
  }
}

/** The shift is closed and this image is new: refuse and say so to the controller. */
async function refuseIfIntakeClosed(deps: ScanDeps, entry: EntryRow, input: UploadInput): Promise<void> {
  if (entry.intake_status !== "closed") return;
  const known = await deps.db.execute(sql`select 1 from sheets where sha256 = ${entry.sha256}`);
  if (known.rows.length > 0) return;
  await deps.db.transaction(async (tx) => {
    await emit(tx, "ops.alert", 1, entry.shift_id, {
      code: "SHEET_AFTER_INTAKE_CLOSED",
      severity: "warning",
      message: "a new sheet arrived for a shift whose intake is closed",
      context: { shiftId: entry.shift_id, batchId: input.batchId, sheetRef: input.sheetRef },
    });
  });
  throw conflict("INTAKE_CLOSED", `intake for ${entry.shift_id} is closed`);
}

/** Streams the body to a temporary key and returns what was seen. The canonical key is never touched here. */
async function streamToTemp(entry: EntryRow, input: UploadInput, tempKey: string): Promise<{ bytes: number; digest: string }> {
  const meter = new Meter(entry.size);
  const stored = storage.put(BUCKET, tempKey, meter, "application/octet-stream");
  const piped = pipeline(input.body, meter);
  const [putResult, pipeResult] = await Promise.allSettled([stored, piped]);
  if (pipeResult.status === "rejected") throw pipeResult.reason;
  if (putResult.status === "rejected") throw putResult.reason;
  return { bytes: meter.bytes, digest: meter.digest() };
}

async function promote(deps: ScanDeps, entry: EntryRow, tempKey: string): Promise<void> {
  const known = await deps.db.execute(sql`select 1 from sheets where sha256 = ${entry.sha256}`);
  const finalKey = sheetKey(entry.sha256);
  // Never overwrite: bytes already stored under this hash were verified when they arrived.
  if (known.rows.length === 0 && !(await storage.exists(BUCKET, finalKey))) {
    const bytes = await storage.getBuffer(BUCKET, tempKey);
    await storage.put(BUCKET, finalKey, bytes, "application/octet-stream");
  }
}

async function removeQuietly(tempKey: string): Promise<void> {
  try {
    await storage.remove(BUCKET, tempKey);
  } catch (err) {
    logger.warn({ tempKey, err: err instanceof Error ? err.name : "unknown" }, "temporary sheet object not removed");
  }
}

/** Streams to a temporary key, verifies, promotes, then records the sheet in one transaction. */
export async function uploadSheet(deps: ScanDeps, input: UploadInput): Promise<UploadResult> {
  const entry = await loadEntry(deps, input);
  if (entry.status !== "missing") {
    input.body.resume();
    return { status: 200, body: { sheetRef: input.sheetRef, status: entry.status === "stored" ? "stored" : "rejected" } };
  }
  if (input.declaredLength !== undefined && input.declaredLength > entry.size) {
    throw new HttpError(413, "SHEET_TOO_LARGE", "body is larger than the manifest size");
  }
  await refuseUnderBackPressure(deps);
  await refuseIfIntakeClosed(deps, entry, input);

  const tempKey = `${INCOMING_PREFIX}${randomUUID()}`;
  try {
    const seen = await streamToTemp(entry, input, tempKey);
    if (seen.bytes !== entry.size) throw new HttpError(422, "SIZE_MISMATCH", "received size differs from the manifest");
    if (seen.digest !== entry.sha256) throw new HttpError(422, "HASH_MISMATCH", "content hash differs from the manifest");
    await promote(deps, entry, tempKey);
  } finally {
    await removeQuietly(tempKey);
  }
  return recordStored(deps, input, entry);
}

async function recordStored(deps: ScanDeps, input: UploadInput, entry: EntryRow): Promise<UploadResult> {
  return deps.db.transaction(async (tx) => {
    // One store at a time per batch, so the "nothing missing" check below sees every committed store.
    await tx.execute(sql`select 1 from batches where batch_id = ${input.batchId} for update`);
    // Compare-and-set: whoever moves the entry from missing to stored does the rest; a concurrent twin sees 0 rows.
    const moved = await tx.execute(sql`
      update manifest_entries set status = 'stored'
      where batch_id = ${input.batchId} and sheet_ref = ${input.sheetRef} and status = 'missing'
      returning sheet_ref`);
    if (moved.rows.length === 0) return { status: 200, body: { sheetRef: input.sheetRef, status: "stored" } } as UploadResult;

    const sheetId = randomUUID();
    const created = await tx.execute<{ sheet_id: string }>(sql`
      insert into sheets (sheet_id, sha256, object_key, size, shift_id, first_batch_id, first_sheet_ref)
      values (${sheetId}, ${entry.sha256}, ${sheetKey(entry.sha256)}, ${entry.size}, ${entry.shift_id}, ${input.batchId}, ${input.sheetRef})
      on conflict (sha256) do nothing
      returning sheet_id`);
    let status: "stored" | "rejected" = "stored";
    if (created.rows.length > 0) {
      await emit(tx, "sheet.received", 1, sheetId, {
        sheetId, candidateId: null, shiftId: entry.shift_id, batchId: input.batchId, hubId: entry.hub_id,
        objectKey: sheetKey(entry.sha256), sha256: entry.sha256,
      });
      await enqueue(tx, "scanning.ingest", { sheetId });
      await linkEntry(tx, input, sheetId);
    } else {
      status = await linkExisting(tx, input, entry);
    }
    await tx.execute(sql`
      update batches set status = 'complete'
      where batch_id = ${input.batchId} and status = 'open'
        and not exists (select 1 from manifest_entries where batch_id = ${input.batchId} and status = 'missing')`);
    return { status: 201, body: { sheetRef: input.sheetRef, status } } as UploadResult;
  });
}

type Tx = Parameters<Parameters<ScanDeps["db"]["transaction"]>[0]>[0];

async function linkEntry(tx: Tx, input: UploadInput, sheetId: string): Promise<void> {
  await tx.execute(sql`
    update manifest_entries set sheet_id = ${sheetId} where batch_id = ${input.batchId} and sheet_ref = ${input.sheetRef}`);
}

/** The same bytes are already a sheet (this batch twice, or another batch): link, add nothing. */
async function linkExisting(tx: Tx, input: UploadInput, entry: EntryRow): Promise<"stored" | "rejected"> {
  const found = await tx.execute<{ sheet_id: string; status: string }>(sql`
    select sheet_id, status from sheets where sha256 = ${entry.sha256}`);
  const sheet = found.rows[0];
  if (!sheet) throw new Error("sheet vanished after conflict");
  await linkEntry(tx, input, sheet.sheet_id);
  if (sheet.status !== "quarantined") return "stored";
  await tx.execute(sql`
    update manifest_entries set status = 'rejected', reject_reason = 'corrupt'
    where batch_id = ${input.batchId} and sheet_ref = ${input.sheetRef}`);
  return "rejected";
}

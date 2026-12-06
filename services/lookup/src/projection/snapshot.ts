import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { sql } from "drizzle-orm";
import { SNAPSHOT_BUCKET, parseSnapshotLine, type SnapshotEntry } from "@ph/contracts";
import { PermanentError, RetryableError, storage, type Tx } from "@ph/platform";

export interface SnapshotRef {
  objectKey: string;
  sha256: string;
  count: number;
}

/** What a candidate may read about one result: the entry without sheet, image or department fields. */
export function bodyOf(e: SnapshotEntry): { entry: Record<string, unknown>; explanation: unknown } {
  return {
    entry: {
      shiftId: e.shiftId,
      keyVersion: e.keyVersion,
      normalisationVersion: e.normalisationVersion,
      raw: e.raw,
      normalised: e.normalised,
      correct: e.correct,
      wrong: e.wrong,
      blank: e.blank,
      dropped: e.dropped,
      rank: e.rank,
      selectedPost: e.selectedPost,
    },
    explanation: e.explanation,
  };
}

async function insertBatch(tx: Tx, revisionNo: number, batch: SnapshotEntry[]): Promise<number> {
  const rows = batch.map((e) => ({ c: e.candidateId, b: bodyOf(e) }));
  await tx.execute(sql`
    insert into result_entries (revision_no, candidate_id, body)
    select ${revisionNo}, r->>'c', r->'b' from jsonb_array_elements(${JSON.stringify(rows)}::jsonb) r
    on conflict do nothing`);
  const picked = batch.filter((e) => e.departmentId !== null && e.selectedPost !== null && e.rank !== null);
  if (picked.length > 0) {
    const sel = picked.map((e) => ({ d: e.departmentId, c: e.candidateId, p: e.selectedPost, r: e.rank }));
    await tx.execute(sql`
      insert into dept_selections (revision_no, department_id, candidate_id, post_code, rank)
      select ${revisionNo}, s->>'d', s->>'c', s->>'p', (s->>'r')::int from jsonb_array_elements(${JSON.stringify(sel)}::jsonb) s
      on conflict do nothing`);
  }
  return batch.length;
}

async function openSnapshot(ref: SnapshotRef): Promise<AsyncIterable<unknown>> {
  try {
    return await storage.get(SNAPSHOT_BUCKET, ref.objectKey);
  } catch (err) {
    const name = (err as { name?: string }).name;
    // The object is written before the event is announced, but a slow store or a lagging replica can still miss it for a moment.
    if (name === "NoSuchKey" || name === "NotFound" || name === "NoSuchBucket") throw new RetryableError(`prerequisite: snapshot ${ref.objectKey} is not in the store yet`);
    throw err;
  }
}

/**
 * Streams the snapshot (one JSON object per line), checks its sha256 and entry count, and inserts in batches inside the
 * caller's transaction. A hash or count mismatch throws, so the transaction rolls back and nothing is half loaded.
 */
export async function loadSnapshot(tx: Tx, revisionNo: number, ref: SnapshotRef, batchSize: number): Promise<number> {
  const hash = createHash("sha256");
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let batch: SnapshotEntry[] = [];
  let total = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    total += await insertBatch(tx, revisionNo, batch);
    batch = [];
  };
  const take = async (line: string): Promise<void> => {
    if (line === "") return;
    try {
      batch.push(parseSnapshotLine(line));
    } catch {
      throw new PermanentError(`snapshot ${ref.objectKey} has a line that is not a valid entry`);
    }
    if (batch.length >= batchSize) await flush();
  };
  for await (const chunk of await openSnapshot(ref)) {
    const buf = Buffer.from(chunk as Uint8Array);
    hash.update(buf);
    rest += decoder.write(buf);
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) await take(line);
  }
  await take(rest + decoder.end());
  await flush();
  if (hash.digest("hex") !== ref.sha256) throw new PermanentError(`snapshot ${ref.objectKey} does not match its sha256`);
  const stored = await tx.execute<{ n: number }>(sql`select count(*)::int as n from result_entries where revision_no = ${revisionNo}`);
  const n = stored.rows[0]?.n ?? 0;
  if (n !== ref.count) throw new PermanentError(`snapshot ${ref.objectKey} has ${n} entries, the event says ${ref.count}`);
  return n;
}

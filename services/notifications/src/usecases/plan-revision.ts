import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { SNAPSHOT_BUCKET, parseSnapshotLine, type SnapshotEntry } from "@ph/contracts";
import { clock, emit, logger, storage } from "@ph/platform";
import { kindForEntry, priorityFor } from "../domain/plan.js";

const STALE_CLAIM_SECONDS = 60;

interface PlanRow extends Record<string, unknown> {
  revision_no: number;
  kind: "provisional" | "final" | "correction";
  snapshot_key: string;
  snapshot_sha256: string;
  snapshot_count: number;
}

async function claimDue(db: NodePgDatabase): Promise<PlanRow | undefined> {
  const { rows } = await db.execute<PlanRow>(sql`
    update revision_plans set status = 'planning', claimed_at = now()
    where revision_no = (
      select revision_no from revision_plans
      where (status = 'waiting' and publish_at <= ${clock.iso()}::timestamptz)
         or (status = 'planning' and claimed_at < now() - make_interval(secs => ${STALE_CLAIM_SECONDS}))
      order by revision_no limit 1 for update skip locked)
    returning revision_no, kind, snapshot_key, snapshot_sha256, snapshot_count`);
  return rows[0];
}

/** One pass over the file: its hash and its number of lines, before anything is created from it. */
async function checkFile(key: string): Promise<{ sha256: string; lines: number }> {
  const hash = createHash("sha256");
  let lines = 0;
  let last = 10;
  for await (const chunk of await storage.get(SNAPSHOT_BUCKET, key)) {
    const buf = Buffer.from(chunk as Uint8Array);
    hash.update(buf);
    for (const byte of buf) if (byte === 10) lines += 1;
    last = buf[buf.length - 1] ?? last;
  }
  return { sha256: hash.digest("hex"), lines: last === 10 ? lines : lines + 1 };
}

async function insertBatch(db: NodePgDatabase, revisionNo: number, rows: { c: string; k: string; p: number }[]): Promise<void> {
  await db.execute(sql`
    insert into notifications (candidate_id, kind, ref, priority)
    select r->>'c', r->>'k', ${String(revisionNo)}, (r->>'p')::int from jsonb_array_elements(${JSON.stringify(rows)}::jsonb) r
    on conflict (candidate_id, kind, ref) do nothing`);
  await db.execute(sql`update revision_plans set claimed_at = now() where revision_no = ${revisionNo}`);
}

function noteFor(entry: SnapshotEntry, kind: PlanRow["kind"]): { c: string; k: string; p: number } | null {
  const notificationKind = kindForEntry(kind, entry.changed);
  if (notificationKind === null) return null;
  return { c: entry.candidateId, k: notificationKind, p: priorityFor(notificationKind, entry.selectedPost !== null) };
}

async function createNotifications(db: NodePgDatabase, plan: PlanRow, batch: number): Promise<number> {
  const input = createInterface({ input: await storage.get(SNAPSHOT_BUCKET, plan.snapshot_key), crlfDelay: Infinity });
  let pending: { c: string; k: string; p: number }[] = [];
  let total = 0;
  for await (const line of input) {
    if (line === "") continue;
    const note = noteFor(parseSnapshotLine(line), plan.kind);
    if (note === null) continue;
    pending.push(note);
    if (pending.length >= batch) {
      await insertBatch(db, plan.revision_no, pending);
      total += pending.length;
      pending = [];
    }
  }
  if (pending.length > 0) {
    await insertBatch(db, plan.revision_no, pending);
    total += pending.length;
  }
  return total;
}

async function park(db: NodePgDatabase, revisionNo: number, status: "waiting" | "failed", error: string): Promise<void> {
  await db.execute(sql`update revision_plans set status = ${status}, error = ${error}, claimed_at = null where revision_no = ${revisionNo}`);
}

async function alertBadFile(db: NodePgDatabase, plan: PlanRow, message: string): Promise<void> {
  await db.transaction(async (tx) => {
    await emit(tx, "ops.alert", 1, `revision:${plan.revision_no}`, {
      code: "NOTIFY_SNAPSHOT_MISMATCH", severity: "critical", message, context: { revisionNo: plan.revision_no },
    });
  });
}

async function plan(db: NodePgDatabase, row: PlanRow, batch: number): Promise<void> {
  let file: { sha256: string; lines: number };
  try {
    file = await checkFile(row.snapshot_key);
  } catch (err) {
    // The file is written before the event, but a slow store can miss it for a moment: try again on the next tick.
    await park(db, row.revision_no, "waiting", `snapshot not readable: ${err instanceof Error ? err.name : "error"}`);
    logger.warn({ revisionNo: row.revision_no }, "snapshot not readable yet");
    return;
  }
  if (file.sha256 !== row.snapshot_sha256 || file.lines !== row.snapshot_count) {
    await park(db, row.revision_no, "failed", "snapshot hash or count does not match the approval");
    await alertBadFile(db, row, "snapshot hash or count does not match the approval; no notification was created");
    logger.error({ revisionNo: row.revision_no }, "snapshot does not match the approval");
    return;
  }
  const created = await createNotifications(db, row, batch);
  await db.execute(sql`update revision_plans set status = 'planned', planned_at = ${clock.iso()}::timestamptz, error = null, claimed_at = null where revision_no = ${row.revision_no}`);
  logger.info({ revisionNo: row.revision_no, entries: created }, "revision planned");
}

/** Plans every approved revision whose publish minute has come (business time). Safe to repeat: the unique key makes a second pass add nothing. */
export async function planDueRevisions(db: NodePgDatabase, batch: number): Promise<number> {
  let planned = 0;
  for (let row = await claimDue(db); row !== undefined; row = await claimDue(db)) {
    await plan(db, row, batch);
    planned += 1;
  }
  return planned;
}

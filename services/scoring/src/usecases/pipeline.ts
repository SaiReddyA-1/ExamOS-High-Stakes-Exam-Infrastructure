import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { SHIFT_IDS } from "@ph/contracts";
import { clock, enqueue, logger } from "@ph/platform";
import { one, rows, type Db } from "../db/client.js";
import { latestKeys } from "../db/keys.js";
import { lockGlobal, realTs } from "../db/locks.js";
import { sheetSetHash } from "../domain/sheet-set.js";

export const STEP_PRIORITY = 5;
export type RevisionKind = "provisional" | "final" | "correction";
export type KeyVersions = Record<string, number>;

/** "S1=2,S2=2,S3=2": the stable text of a key version set (dedupe keys, reasons). */
export function keyVersionsText(kv: KeyVersions): string {
  return Object.keys(kv).sort().map((s) => `${s}=${kv[s]}`).join(",");
}

export interface PipelineSpec {
  trigger: string;
  kind: RevisionKind;
  reason: string;
  keyVersions: KeyVersions;
  dedupeKey: string;
}

/**
 * Starts a pipeline run unless one with the same dedupe key exists (then returns that one). A final run is
 * normalise then build_revision; a provisional run is build_revision only. The first job is enqueued in `tx`.
 */
export async function createPipelineRun(tx: Db, spec: PipelineSpec): Promise<{ id: string; created: boolean }> {
  const id = randomUUID();
  const inserted = await one<{ id: string }>(tx, sql`
    insert into pipeline_runs (id, trigger, dedupe_key, kind_of_revision, reason, key_versions, status)
    values (${id}, ${spec.trigger}, ${spec.dedupeKey}, ${spec.kind}, ${spec.reason}, ${JSON.stringify(spec.keyVersions)}::jsonb, 'running')
    on conflict (dedupe_key) do nothing returning id`);
  if (!inserted) {
    const existing = await one<{ id: string }>(tx, sql`select id from pipeline_runs where dedupe_key = ${spec.dedupeKey}`);
    return { id: existing?.id ?? id, created: false };
  }
  const now = realTs(clock.realNow());
  if (spec.kind === "provisional") {
    await tx.execute(sql`insert into pipeline_steps (run_id, step, seq, status, enqueued_at) values (${id}, 'build_revision', 1, 'pending', ${now})`);
    await enqueue(tx, "scoring.jobs", { kind: "build_revision", pipelineRunId: id, kindOfRevision: spec.kind, reason: spec.reason }, { priority: STEP_PRIORITY });
  } else {
    await tx.execute(sql`insert into pipeline_steps (run_id, step, seq, status, enqueued_at) values
      (${id}, 'normalise', 1, 'pending', ${now}), (${id}, 'build_revision', 2, 'blocked', null)`);
    await enqueue(tx, "scoring.jobs", { kind: "normalise", pipelineRunId: id }, { priority: STEP_PRIORITY });
  }
  logger.info({ pipelineRunId: id, kind: spec.kind, trigger: spec.trigger }, "pipeline run started");
  return { id, created: true };
}

/** Shifts the exam has data for: any key, response or intake row. */
async function knownShifts(tx: Db): Promise<string[]> {
  const found = await rows<{ shiftId: string }>(tx, sql`
    select shift_id as "shiftId" from answer_keys union select shift_id from responses union select shift_id from intake_closed`);
  const set = new Set(found.map((r) => r.shiftId));
  return SHIFT_IDS.filter((s) => set.has(s));
}

/**
 * The final key version of every known shift, when every one of them has a final latest key whose rescore run has
 * completed and a closed intake; otherwise null (not ready yet).
 */
export async function finalKeyVersionsIfReady(tx: Db): Promise<KeyVersions | null> {
  const shifts = await knownShifts(tx);
  if (shifts.length === 0) return null;
  const heads = new Map((await latestKeys(tx)).map((h) => [h.shiftId, h]));
  const done = await rows<{ shiftId: string; keyVersion: number }>(tx, sql`
    select shift_id as "shiftId", key_version as "keyVersion" from rescore_runs where status = 'completed'`);
  const closed = new Set((await rows<{ shiftId: string }>(tx, sql`select shift_id as "shiftId" from intake_closed`)).map((r) => r.shiftId));
  const kv: KeyVersions = {};
  for (const shift of shifts) {
    const head = heads.get(shift);
    if (!head || head.kind !== "final" || !closed.has(shift)) return null;
    if (!done.some((d) => d.shiftId === shift && d.keyVersion === head.version)) return null;
    kv[shift] = head.version;
  }
  return kv;
}

/**
 * PLAN C.12: once every shift is rescored at its final key and its intake is closed, start the final pipeline for
 * that key version set (once: the dedupe key is the set). Called by the intake.closed and rescore.completed
 * consumers and by the worker tick; the global lock makes two concurrent callers see each other's rows.
 */
export async function maybeStartFinalPipeline(tx: Db): Promise<string | null> {
  await lockGlobal(tx, "pipelineTrigger");
  const kv = await finalKeyVersionsIfReady(tx);
  if (!kv) return null;
  const text = keyVersionsText(kv);
  const run = await createPipelineRun(tx, {
    trigger: "final keys rescored and intake closed",
    kind: "final",
    reason: `final keys published (${text.replaceAll("=", " v").replaceAll(",", ", ")})`,
    keyVersions: kv,
    dedupeKey: `final:${text}`,
  });
  return run.created ? run.id : null;
}

export interface Blocker {
  gate: string;
  detail: string;
  /** more responses than the closed intake promised: waiting cannot fix it */
  overshoot?: boolean;
}

/**
 * Completeness before normalising (audit B1, J4): per shift, the active responses must be exactly the set
 * intake.closed promised (same count, same sorted-id hash). Scanning may publish intake.closed before the last
 * sheet.read, so a mismatch means "wait", never "fail".
 */
export async function completenessBlockers(tx: Db, keyVersions: KeyVersions): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  for (const shift of Object.keys(keyVersions).sort()) {
    const intake = await one<{ scoreable: number; sheetSetHash: string }>(tx, sql`
      select scoreable, sheet_set_hash as "sheetSetHash" from intake_closed where shift_id = ${shift}`);
    if (!intake) {
      blockers.push({ gate: "intake", detail: `${shift}: intake is not closed` });
      continue;
    }
    // Counts first: the ids (about 9 lakh at full scale) are loaded and hashed only when the counts already match.
    const counted = await one<{ n: number }>(tx, sql`select count(*)::int as n from responses where shift_id = ${shift} and status = 'active'`);
    const have = counted?.n ?? 0;
    if (have !== intake.scoreable) {
      blockers.push({ gate: "sheets", detail: `${shift}: ${have} responses, intake closed with ${intake.scoreable}`, overshoot: have > intake.scoreable });
      continue;
    }
    const ids = (await rows<{ sheetId: string }>(tx, sql`
      select sheet_id as "sheetId" from responses where shift_id = ${shift} and status = 'active'`)).map((r) => r.sheetId);
    if (sheetSetHash(ids) !== intake.sheetSetHash) {
      blockers.push({ gate: "sheets", detail: `${shift}: the response set differs from the closed intake set` });
    }
  }
  return blockers;
}

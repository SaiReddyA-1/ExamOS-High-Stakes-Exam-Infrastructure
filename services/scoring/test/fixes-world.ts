import { expect } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import type { ShiftId } from "@ph/contracts";
import { SNAPSHOT_BUCKET, parseSnapshotLine, type SnapshotEntry } from "@ph/contracts";
import { clock, configureOutbox, storage } from "@ph/platform";
import { sheetSetHash } from "../src/domain/sheet-set.js";
import { api, applicationConfirmed, candidateId, connectBroker, createPool, initTestPlatform, resetScoring, shiftOf, waitFor } from "./helpers.js";

// A tiny exam for the fix tests: 2 candidates per shift, 150 questions, every question accepts "A".
export const PER_SHIFT = 2;
export const TOTAL = 3 * PER_SHIFT;
export const SHIFTS: ShiftId[] = ["S1", "S2", "S3"];
export const sheetIdOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const answersOf = (n: number): string => "A".repeat(100 + n * 5).padEnd(150, "B");
export const keyItems = () => Array.from({ length: 150 }, (_, i) => ({ questionNo: i + 1, accepted: ["A"] }));

export function sheetRead(n: number, readVersion = 1, answers = answersOf(n)) {
  return {
    sheetId: sheetIdOf(n), candidateId: candidateId(n), shiftId: shiftOf(n, PER_SHIFT), answers, source: "machine",
    objectKey: `sheets/${n}`, sha256: createHash("sha256").update(`sheet ${n}`).digest("hex"), readVersion,
  };
}

export const world = () => {
  initTestPlatform();
  // Tests that call job handlers in this process emit events (ops.alert) through the outbox.
  configureOutbox({ serviceName: "scoring", now: () => clock.now(), currentTraceId: () => randomUUID() });
  return { pool: createPool() };
};

export type Broker = Awaited<ReturnType<typeof connectBroker>>;

/** Fresh slot: provisional keys, 6 candidates scored at v1, every intake closed. */
export async function setupWorld(broker: Broker, pool: ReturnType<typeof createPool>, opts: { closeIntake?: boolean } = {}): Promise<void> {
  await resetScoring();
  for (const s of SHIFTS) expect201(await api("PUT", `/admin/keys/${s}/provisional`, { items: keyItems() }));
  for (let n = 1; n <= TOTAL; n++) await broker.publishEvent("application.confirmed", candidateId(n), applicationConfirmed(n));
  for (let n = 1; n <= TOTAL; n++) await broker.publishEvent("sheet.read", candidateId(n), sheetRead(n));
  await waitFor("6 scores and 3 completed rescore runs", async () => {
    const a = await pool.query("select count(*)::int as n from scores where key_version = 1");
    const b = await pool.query("select count(*)::int as n from rescore_runs where status = 'completed'");
    const c = await pool.query("select count(*)::int as n from candidates");
    return a.rows[0].n === TOTAL && b.rows[0].n === 3 && c.rows[0].n === TOTAL;
  });
  if (opts.closeIntake !== false) await closeIntakes(broker);
}

export async function closeIntakes(broker: Broker): Promise<void> {
  for (const shift of SHIFTS) {
    const ids = Array.from({ length: TOTAL }, (_, i) => i + 1).filter((n) => shiftOf(n, PER_SHIFT) === shift).map(sheetIdOf);
    await broker.publishEvent("intake.closed", shift, { shiftId: shift, scoreableSheets: ids.length, sheetSetHash: sheetSetHash(ids) });
  }
}

function expect201(res: { status: number }): void {
  if (res.status !== 201 && res.status !== 200) throw new Error(`setup call failed: ${res.status}`);
}

/** A final key version for a shift; `changes` accept "B" for the listed questions. */
export async function finalKey(shift: ShiftId, baseVersion: number, questions: number[]): Promise<number> {
  const res = await api<{ keyVersion: number }>("POST", `/admin/keys/${shift}/revisions`, {
    reason: "final key", final: true, baseVersion, changes: questions.map((q) => ({ questionNo: q, accepted: ["B"] })),
  });
  if (res.status !== 201) throw new Error(`final key failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.keyVersion;
}

export interface RevisionView { revisionNo: number; kind: string; status: string; entryCount: number; snapshot: { objectKey: string; sha256: string } }

export async function draftRevision(no: number): Promise<RevisionView> {
  return waitFor(`draft revision ${no}`, async () => {
    const res = await api<RevisionView>("GET", `/admin/revisions/${no}`);
    return res.status === 200 && res.body.status === "draft" ? res.body : undefined;
  });
}

export async function snapshotOf(rev: RevisionView): Promise<SnapshotEntry[]> {
  const body = await storage.getBuffer(SNAPSHOT_BUCKET, rev.snapshot.objectKey);
  return body.toString("utf8").trimEnd().split("\n").map(parseSnapshotLine);
}

/** Business time is pinned so publishAt can be written as a literal. */
export async function pinClock(): Promise<void> {
  await api("POST", "/control/clock", { setTo: "2026-12-20T10:00:00+05:30" });
  await new Promise((r) => setTimeout(r, 1_000));
}
export const PUBLISH_AT = "2026-12-20T11:00:00+05:30";

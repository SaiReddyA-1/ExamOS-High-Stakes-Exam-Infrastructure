import { randomUUID } from "node:crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { DEFAULT_MARKING, type ShiftId } from "@ph/contracts";
import { clock, conflict, emit, logger, notFound } from "@ph/platform";
import type { Db } from "../db/client.js";
import { keyItems, latestKey } from "../db/keys.js";
import { lockShift } from "../db/locks.js";
import { answerKeyItems, answerKeys } from "../db/schema.js";
import { applyChanges, diffKeys, provisionalItems, sameKey, type KeyChange, type RequestedChange } from "../domain/keys.js";
import { markingHundredths, type KeyItem, type Marking } from "../domain/score.js";
import { createRescoreRun } from "./rescore.js";

export interface PublishedKey {
  shiftId: ShiftId;
  keyVersion: number;
  kind: "provisional" | "final";
  runId: string | null;
  changes: KeyChange[];
  created: boolean;
}

interface NewVersion {
  shiftId: ShiftId;
  version: number;
  kind: "provisional" | "final";
  reason: string;
  items: KeyItem[];
  marking: Marking;
  changes: KeyChange[];
}

/** Inserts the version and its 150 items, announces key.published and starts the rescore run, all in `tx`. */
async function publishVersion(tx: Db, v: NewVersion, chunkSize: number): Promise<string> {
  await tx.insert(answerKeys).values({
    shiftId: v.shiftId, version: v.version, keyId: randomUUID(), kind: v.kind, reason: v.reason,
    marking: v.marking, changes: v.changes, publishedAt: clock.iso(),
  });
  await tx.insert(answerKeyItems).values(
    v.items.map((i) => ({ shiftId: v.shiftId, version: v.version, questionNo: i.questionNo, accepted: i.accepted, dropped: i.dropped })),
  );
  await emit(tx, "key.published", 1, v.shiftId, { shiftId: v.shiftId, keyVersion: v.version, kind: v.kind, reason: v.reason, changes: v.changes });
  const runId = await createRescoreRun(tx, v.shiftId, v.version, chunkSize);
  logger.info({ shiftId: v.shiftId, keyVersion: v.version, kind: v.kind, changes: v.changes.length }, "key version published");
  return runId;
}

/**
 * PUT /admin/keys/:shiftId/provisional: the first key of a shift. Repeating the same PUT returns the same version;
 * a different key once one exists is refused (later keys are revisions, versions are immutable).
 */
export async function putProvisionalKey(
  db: NodePgDatabase,
  input: { shiftId: ShiftId; items: { questionNo: number; accepted: string[] }[]; marking: Marking | undefined },
  chunkSize: number,
): Promise<PublishedKey> {
  const items = provisionalItems(input.items);
  const marking = input.marking ?? DEFAULT_MARKING;
  markingHundredths(marking);
  return db.transaction(async (tx) => {
    await lockShift(tx, input.shiftId, "exclusive");
    const head = await latestKey(tx, input.shiftId);
    if (head) {
      const same = head.version === 1 && sameKey({ items: await keyItems(tx, head), marking: head.marking }, { items, marking });
      if (!same) throw conflict("KEY_EXISTS", "this shift already has a key; publish a revision instead");
      return { shiftId: input.shiftId, keyVersion: 1, kind: head.kind, runId: null, changes: [], created: false };
    }
    const runId = await publishVersion(tx, { shiftId: input.shiftId, version: 1, kind: "provisional", reason: "provisional key", items, marking, changes: [] }, chunkSize);
    return { shiftId: input.shiftId, keyVersion: 1, kind: "provisional", runId, changes: [], created: true };
  });
}

export interface KeyRevisionInput {
  shiftId: ShiftId;
  reason: string;
  final: boolean;
  changes: RequestedChange[];
  marking: Marking | undefined;
  baseVersion: number | undefined;
}

/**
 * POST /admin/keys/:shiftId/revisions: the next version is the latest one with the changes applied. With
 * `baseVersion` a stale or repeated submit gets 409 KEY_VERSION_CHANGED instead of a second version and run.
 */
export async function reviseKey(db: NodePgDatabase, input: KeyRevisionInput, chunkSize: number): Promise<PublishedKey> {
  if (input.marking) markingHundredths(input.marking);
  return db.transaction(async (tx) => {
    await lockShift(tx, input.shiftId, "exclusive");
    const head = await latestKey(tx, input.shiftId);
    if (!head) throw notFound("KEY_NOT_FOUND", "this shift has no key yet; put the provisional key first");
    if (input.baseVersion !== undefined && input.baseVersion !== head.version) {
      throw conflict("KEY_VERSION_CHANGED", `the latest key version is ${head.version}, not ${input.baseVersion}`);
    }
    if (head.kind === "final" && !input.final) throw conflict("KEY_ALREADY_FINAL", "a final key exists; later revisions must be final too");
    const before = await keyItems(tx, head);
    const items = applyChanges(before, input.changes);
    const kind = input.final ? "final" : "provisional";
    const changes = diffKeys(before, items);
    const marking = input.marking ?? head.marking;
    const version = head.version + 1;
    const runId = await publishVersion(tx, { shiftId: input.shiftId, version, kind, reason: input.reason, items, marking, changes }, chunkSize);
    return { shiftId: input.shiftId, keyVersion: version, kind, runId, changes, created: true };
  });
}

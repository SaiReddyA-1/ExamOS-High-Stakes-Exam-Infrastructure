import { sql } from "drizzle-orm";
import type { KeyVersionData } from "../domain/explain.js";
import type { KeyItem, Marking } from "../domain/score.js";
import { isoText, one, rows, type Db } from "./client.js";

export interface KeyHead {
  shiftId: string;
  version: number;
  keyId: string;
  kind: "provisional" | "final";
  marking: Marking;
}

// Key versions are immutable, so their items are cached by the row's random key_id (never by shift and version,
// which repeat after /control/reset).
const itemCache = new Map<string, KeyItem[]>();

export function clearKeyCache(): void {
  itemCache.clear();
}

const headColumns = sql`shift_id as "shiftId", version, key_id as "keyId", kind, marking`;

export async function latestKey(db: Db, shiftId: string): Promise<KeyHead | undefined> {
  return one<KeyHead & Record<string, unknown>>(db, sql`
    select ${headColumns} from answer_keys where shift_id = ${shiftId} order by version desc limit 1`);
}

export async function keyHead(db: Db, shiftId: string, version: number): Promise<KeyHead | undefined> {
  return one<KeyHead & Record<string, unknown>>(db, sql`
    select ${headColumns} from answer_keys where shift_id = ${shiftId} and version = ${version}`);
}

export async function keyHeads(db: Db, shiftId: string): Promise<KeyHead[]> {
  return rows<KeyHead & Record<string, unknown>>(db, sql`
    select ${headColumns} from answer_keys where shift_id = ${shiftId} order by version`);
}

/** The latest key version of every shift that has one. */
export async function latestKeys(db: Db): Promise<KeyHead[]> {
  return rows<KeyHead & Record<string, unknown>>(db, sql`
    select distinct on (shift_id) ${headColumns} from answer_keys order by shift_id, version desc`);
}

export async function keyItems(db: Db, head: KeyHead): Promise<KeyItem[]> {
  const cached = itemCache.get(head.keyId);
  if (cached) return cached;
  const items = await rows<{ questionNo: number; accepted: string[]; dropped: boolean }>(db, sql`
    select question_no as "questionNo", accepted, dropped from answer_key_items
    where shift_id = ${head.shiftId} and version = ${head.version} order by question_no`);
  if (items.length === 150) itemCache.set(head.keyId, items);
  return items;
}

export async function keyData(db: Db, head: KeyHead): Promise<KeyVersionData> {
  return { version: head.version, items: await keyItems(db, head), marking: head.marking };
}

/** GET /keys/:shiftId: every published version with its marking and the changes against the version before. */
export async function publishedVersions(db: Db, shiftId: string) {
  return rows<{ keyVersion: number; kind: string; reason: string; publishedAt: string; marking: Marking; changes: unknown[] }>(db, sql`
    select version as "keyVersion", kind, reason, ${isoText(sql`published_at`)} as "publishedAt", marking, changes
    from answer_keys where shift_id = ${shiftId} order by version`);
}

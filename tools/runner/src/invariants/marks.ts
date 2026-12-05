// Shared by the INV5 and INV7 oracles: the answers on a sheet come from the sheet image in
// the object store (read with the shared codec, never from scoring), the key content from
// what the runner itself published, and each question's mark from the frozen marking rule.
import { createHash } from "node:crypto";
import { readSheet } from "@ph/contracts";
import { parseScaled, scoreSheet } from "@ph/testkit";
import type { KeyItem, Marking, SheetScore } from "@ph/testkit";
import type { ReadOnlyS3 } from "../s3.js";
import type { KeyRecord, World } from "../world.js";

// Where scanning keeps a stored image. The contract says "stored at sheets/<sha256>" without
// fixing bucket and key; the runner tries these layouts and remembers the first that answers.
export const SHEET_LAYOUTS: readonly { bucket: string; key: (sha: string) => string }[] = [
  { bucket: "sheets", key: (sha) => sha },
  { bucket: "sheets", key: (sha) => `sheets/${sha}` },
  { bucket: "scans", key: (sha) => `sheets/${sha}` },
  { bucket: "scanning", key: (sha) => `sheets/${sha}` },
];

export type ImageResult =
  | { kind: "answers"; answers: string; source: "image" | "manual" }
  | { kind: "missing" }
  | { kind: "hash-mismatch"; actual: string }
  | { kind: "no-answers"; reason: string };

const layoutCache = new WeakMap<ReadOnlyS3, number>();

async function fetchImage(s3: ReadOnlyS3, sha: string): Promise<Buffer | null> {
  const known = layoutCache.get(s3);
  const order = known === undefined ? SHEET_LAYOUTS.map((_, i) => i) : [known];
  for (const i of order) {
    const layout = SHEET_LAYOUTS[i] as (typeof SHEET_LAYOUTS)[number];
    const bytes = await s3.get(layout.bucket, layout.key(sha)).catch(() => null);
    if (bytes) {
      layoutCache.set(s3, i);
      return bytes;
    }
  }
  return null;
}

// The image must exist and hash to the sha256 scanning recorded; its answers are what the
// candidate marked (or, for an unreadable sheet, what the runner keyed as reviewer).
export async function answersFromImage(s3: ReadOnlyS3, world: World, sheetId: string, sha: string): Promise<ImageResult> {
  const bytes = await fetchImage(s3, sha);
  if (!bytes) return { kind: "missing" };
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha) return { kind: "hash-mismatch", actual };
  const read = readSheet(bytes);
  if (read.kind === "read") return { kind: "answers", answers: read.answers, source: "image" };
  const manual = world.manualAnswers[sheetId];
  if (manual !== undefined) return { kind: "answers", answers: manual, source: "manual" };
  return { kind: "no-answers", reason: read.kind === "corrupt" ? `corrupt image: ${read.reason}` : "unreadable image and no reviewer answers recorded" };
}

const imageCache = new WeakMap<World, Map<string, Promise<ImageResult>>>();

export function cachedAnswers(s3: ReadOnlyS3, world: World, sheetId: string, sha: string): Promise<ImageResult> {
  let m = imageCache.get(world);
  if (!m) { m = new Map(); imageCache.set(world, m); }
  let p = m.get(sheetId);
  if (!p) { p = answersFromImage(s3, world, sheetId, sha); m.set(sheetId, p); }
  return p;
}

export function keyIndex(keys: readonly KeyRecord[]): Map<string, KeyRecord> {
  return new Map(keys.map((k) => [`${k.shiftId}|${k.keyVersion}`, k]));
}

export function expectedScore(answers: string, key: KeyRecord): SheetScore {
  return scoreSheet(answers, key.items, key.marking);
}

// One question's mark in hundredths, by the same rule as the oracle's scoreSheet.
export function questionMark(answer: string, item: KeyItem, marking: Marking): bigint {
  if (item.dropped) return parseScaled(marking.correct, 2);
  if (answer === "-") return parseScaled(marking.blank, 2);
  return item.accepted.includes(answer) ? parseScaled(marking.correct, 2) : parseScaled(marking.wrong, 2);
}

// Questions whose mark differs between two key versions for these answers, with the change in hundredths.
export function questionDeltas(answers: string, before: KeyRecord, after: KeyRecord): Map<number, bigint> {
  const b = new Map(before.items.map((i) => [i.questionNo, i]));
  const out = new Map<number, bigint>();
  for (const item of after.items) {
    const old = b.get(item.questionNo);
    const answer = answers[item.questionNo - 1] ?? "-";
    if (!old) continue;
    const d = questionMark(answer, item, after.marking) - questionMark(answer, old, before.marking);
    if (d !== 0n) out.set(item.questionNo, d);
  }
  return out;
}

// "+1.25", "1.25" and "-0.25" all parse; a delta is a decimal string with at most 2 places.
export function parseDelta(text: string): bigint {
  return parseScaled(text.trim().replace(/^\+/, ""), 2);
}

// A deterministic sample: everything up to `max`, otherwise the ids whose hash falls lowest.
export function sampleIds(ids: readonly string[], max: number, seed: string): string[] {
  if (ids.length <= max) return [...ids];
  const scored = ids.map((id) => ({ id, h: createHash("sha256").update(`${seed}|${id}`).digest("hex") }));
  return scored.sort((a, b) => (a.h < b.h ? -1 : 1)).slice(0, max).map((x) => x.id);
}

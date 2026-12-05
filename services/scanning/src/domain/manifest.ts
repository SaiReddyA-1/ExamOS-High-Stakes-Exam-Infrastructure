import { createHash } from "node:crypto";

export interface ManifestEntry {
  sheetRef: string;
  sha256: string;
  size: number;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Entries sorted by sheetRef, so the same manifest in any order gives the same hash. */
export function sortedManifest(entries: readonly ManifestEntry[]): ManifestEntry[] {
  return [...entries].sort((a, b) => (a.sheetRef < b.sheetRef ? -1 : a.sheetRef > b.sheetRef ? 1 : 0));
}

/** Identity of a batch definition: shift plus every entry. Creating the same batch again must give the same value. */
export function manifestHash(shiftId: string, entries: readonly ManifestEntry[]): string {
  const canonical = sortedManifest(entries).map((e) => `${e.sheetRef}|${e.sha256}|${e.size}`).join("\n");
  return sha256Hex(`${shiftId}\n${canonical}`);
}

export function duplicateRefs(entries: readonly ManifestEntry[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.sheetRef)) dup.add(e.sheetRef);
    seen.add(e.sheetRef);
  }
  return [...dup];
}

/** The intake.closed hash: sha256 of the sorted sheet ids joined by newlines. */
export function sheetSetHash(sheetIds: readonly string[]): string {
  return sha256Hex([...sheetIds].sort().join("\n"));
}

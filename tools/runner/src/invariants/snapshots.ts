// Revision snapshots read straight from the object store with the runner's own S3 client
// (bucket `snapshots`, key `revisions/<n>.ndjson`), parsed with the contract schema. Cached
// per scenario world, because INV5 and INV7 both read them.
import { createHash } from "node:crypto";
import { parseSnapshotLine, SNAPSHOT_BUCKET, snapshotKey } from "@ph/contracts";
import type { SnapshotEntry } from "@ph/contracts";
import type { ReadOnlyS3 } from "../s3.js";
import type { World } from "../world.js";

export type SnapshotRead = { revisionNo: number; entries: SnapshotEntry[]; sha256: string } | { revisionNo: number; missing: true } | { revisionNo: number; error: string };

export function parseSnapshot(text: string): SnapshotEntry[] {
  return text.split("\n").filter((l) => l.trim().length > 0).map(parseSnapshotLine);
}

async function readOne(s3: ReadOnlyS3, revisionNo: number): Promise<SnapshotRead> {
  try {
    const bytes = await s3.get(SNAPSHOT_BUCKET, snapshotKey(revisionNo));
    if (!bytes) return { revisionNo, missing: true };
    return { revisionNo, entries: parseSnapshot(bytes.toString("utf8")), sha256: createHash("sha256").update(bytes).digest("hex") };
  } catch (err) {
    return { revisionNo, error: err instanceof Error ? err.message : String(err) };
  }
}

const cache = new WeakMap<World, { key: string; reads: Promise<SnapshotRead[]> }>();

// Re-read when the scenario has built more revisions since the last read.
export function loadSnapshots(s3: ReadOnlyS3, world: World): Promise<SnapshotRead[]> {
  const key = world.revisions.join(",");
  const hit = cache.get(world);
  if (hit && hit.key === key) return hit.reads;
  const reads = Promise.all(world.revisions.map((n) => readOne(s3, n)));
  cache.set(world, { key, reads });
  return reads;
}

export const hasEntries = (r: SnapshotRead): r is { revisionNo: number; entries: SnapshotEntry[]; sha256: string } => "entries" in r;

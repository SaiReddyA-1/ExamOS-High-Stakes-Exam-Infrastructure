import { createHash } from "node:crypto";
import { encodeSnapshotLine, type SnapshotEntry } from "@ph/contracts";

/**
 * The snapshot file: one JSON line per entry, sorted by candidateId (code unit order), each line ending in "\n".
 * Nothing time-dependent goes in, so building the same revision twice gives the same bytes and the same sha256.
 */
export function buildSnapshot(entries: readonly SnapshotEntry[]): { body: Buffer; sha256: string; count: number } {
  const sorted = [...entries].sort((a, b) => (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));
  const body = Buffer.from(sorted.map((e) => `${encodeSnapshotLine(e)}\n`).join(""), "utf8");
  return { body, sha256: createHash("sha256").update(body).digest("hex"), count: sorted.length };
}

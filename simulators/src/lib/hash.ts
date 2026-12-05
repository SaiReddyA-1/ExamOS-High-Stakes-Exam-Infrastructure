import { createHash } from "node:crypto";

/**
 * A number in [0, 1) decided only by the seed and a reference. Random faults use this instead of a
 * random call, so the same seed makes the same message fail on every run.
 */
export function hashUnit(seed: number, ref: string): number {
  const digest = createHash("sha256").update(`${seed}:${ref}`).digest();
  return digest.readUIntBE(0, 6) / 2 ** 48;
}

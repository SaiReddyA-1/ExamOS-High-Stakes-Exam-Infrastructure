import { createHmac, timingSafeEqual } from "node:crypto";

/** Keyed hash of a date of birth. The candidate id is part of the message, so equal dates give different hashes. */
export function dobHash(pepper: string, candidateId: string, dob: string): string {
  return createHmac("sha256", pepper).update(`${candidateId}:${dob}`).digest("hex");
}

/** Constant time comparison of two hex hashes. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// Input and result hashes of a run. The result hash follows TASKS.md "Contracts" item 7 exactly;
// the runner implements the same rule independently (@ph/testkit assignmentHash).
import { createHash } from "node:crypto";
import { compareText } from "./allocate-objects.js";
import type { AllocationInput } from "../../src/domain/types.js";

export interface SeatLine {
  candidateId: string;
  centreId: string;
  shiftId: string;
  seatNo: number;
}

/** sha256 hex of "candidateId,centreId,shiftId,seatNo\n" per active assignment, sorted by candidateId. */
export function resultHash(rows: readonly SeatLine[]): string {
  const sorted = [...rows].sort((a, b) => compareText(a.candidateId, b.candidateId));
  const hash = createHash("sha256");
  for (const r of sorted) hash.update(`${r.candidateId},${r.centreId},${r.shiftId},${r.seatNo}\n`, "utf8");
  return hash.digest("hex");
}

/**
 * sha256 hex over a canonical text of everything the rule reads: the seed, every applicant, every
 * active centre and every open seat, each list sorted, one JSON array per line (so a comma or a
 * quote in a district name cannot make two different inputs collide).
 */
export function inputHash(input: AllocationInput, seed: number): string {
  const hash = createHash("sha256");
  hash.update(`${JSON.stringify(["seed", seed])}\n`);
  const applicants = [...input.applicants].sort((a, b) => compareText(a.candidateId, b.candidateId));
  for (const a of applicants) {
    hash.update(`${JSON.stringify(["A", a.candidateId, a.districtPrefs, a.needGround, a.needScribe, a.appliedAt])}\n`);
  }
  const centres = [...input.centres].sort((a, b) => compareText(a.centreId, b.centreId));
  for (const c of centres) hash.update(`${JSON.stringify(["C", c.centreId, c.district])}\n`);
  const seats = [...input.seats].sort(
    (a, b) => compareText(a.centreId, b.centreId) || compareText(a.shiftId, b.shiftId) || a.seatNo - b.seatNo,
  );
  for (const s of seats) hash.update(`${JSON.stringify(["T", s.centreId, s.shiftId, s.seatNo, s.seatType])}\n`);
  return hash.digest("hex");
}

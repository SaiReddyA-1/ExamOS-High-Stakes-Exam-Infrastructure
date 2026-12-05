import { createHash } from "node:crypto";
import type { AssignmentLine } from "./types.js";

// Assignment result hash, implemented here independently of allocation (TASKS.md
// "Contracts" item 7): sha256 hex of "candidateId,centreId,shiftId,seatNo\n" per active
// assignment, sorted by candidateId. Rows carrying a status other than "active" are skipped.
// Sorting compares UTF-16 code units, not locale order, so it is the same everywhere.
export function assignmentHash(rows: readonly AssignmentLine[]): string {
  const active = rows.filter((r) => r.status === undefined || r.status === "active");
  const sorted = [...active].sort((a, b) => (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));
  const hash = createHash("sha256");
  for (const r of sorted) hash.update(`${r.candidateId},${r.centreId},${r.shiftId},${r.seatNo}\n`, "utf8");
  return hash.digest("hex");
}

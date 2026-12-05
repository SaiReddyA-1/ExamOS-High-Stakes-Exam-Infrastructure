import type { SheetReadResult } from "@ph/contracts";

export type AttendanceStatus = "present" | "absent";

/** What happens to a sheet once the reader has answered. Pure: the caller supplies what it looked up. */
export type IngestDecision =
  | { kind: "quarantine"; reason: string }
  | { kind: "review"; reason: "unreadable"; candidateId: string | null; partial: string; lowConfidence: number[] }
  | { kind: "review"; reason: "conflict"; candidateId: string; partial: string; lowConfidence: number[] }
  | { kind: "accept"; candidateId: string; answers: string; next: AcceptedStatus };

export type AcceptedStatus = "released" | "awaiting_attendance" | "flagged_absent";

/** Release rule: a read sheet goes to scoring only when its candidate is marked present. */
export function statusAfterRead(attendance: AttendanceStatus | null): AcceptedStatus {
  if (attendance === "present") return "released";
  if (attendance === "absent") return "flagged_absent";
  return "awaiting_attendance";
}

/** `hasOtherScoreable`: another sheet of the same candidate is already read, awaiting attendance or released. */
export function decideIngest(read: SheetReadResult, attendance: AttendanceStatus | null, hasOtherScoreable: boolean): IngestDecision {
  if (read.kind === "corrupt") return { kind: "quarantine", reason: read.reason };
  if (read.kind === "unreadable") {
    return { kind: "review", reason: "unreadable", candidateId: read.candidateId, partial: read.partial, lowConfidence: read.lowConfidence };
  }
  if (hasOtherScoreable) {
    return { kind: "review", reason: "conflict", candidateId: read.candidateId, partial: read.answers, lowConfidence: [] };
  }
  return { kind: "accept", candidateId: read.candidateId, answers: read.answers, next: statusAfterRead(attendance) };
}

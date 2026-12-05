// Shapes copied from TASKS.md "Contracts" so the runner compiles before P0-B2 merges.
// After the merge, replace these with imports from @ph/contracts (same names, same fields).
import type { CentreInput, ShiftId } from "@ph/testkit";

export type { CentreInput, ShiftId };

export type InvariantId = "INV1" | "INV2" | "INV3" | "INV4" | "INV5" | "INV6" | "INV7" | "INV8" | "INV9" | "INV10";
export const INVARIANT_IDS: readonly InvariantId[] = ["INV1", "INV2", "INV3", "INV4", "INV5", "INV6", "INV7", "INV8", "INV9", "INV10"];

export type EvidenceSource = "simulator-ledger" | "public-api" | "runner-oracle" | "object-store" | "service-self-check";

// expectedRows: how many rows the runner knows this check must see (from what the scenario did).
// checked 0 with expectedRows above 0 means the work never happened or was not read: a FAIL.
export interface Evidence { source: EvidenceSource; check: string; checked: number; violations: number; sample: unknown[]; expectedRows?: number }

export interface InvariantResult {
  id: InvariantId;
  name: string;
  // NA: the scenario did not exercise this invariant. BLOCKED: a check crashed, a route was missing or a
  // service was unreachable, so the invariant could not be judged (a scenario that hits it fails).
  status: "PASS" | "FAIL" | "NA" | "BLOCKED";
  evidence: Evidence[];
  naReason?: string;
  failReason?: string;
  blockedReason?: string;
  notes?: string[];            // skipped sub-checks and fallbacks, shown in verbose and JSON output even on PASS
}

export interface SelfCheck { id: InvariantId; name: string; ok: boolean; checked: number; violations: number; sample: unknown[] }

export type Role = "candidate" | "controller" | "reviewer" | "helpdesk" | "department";

export interface Page<T> { items: T[]; nextCursor: string | null }

export interface AssignmentItem {
  candidateId: string; version: number; centreId: string; shiftId: ShiftId; seatNo: number;
  seatType: "general" | "ground" | "scribe"; status: string; runId: string;
}
export interface UnplacedItem { candidateId: string; reason: string; runId: string }
export interface CardItem {
  cardId: string; candidateId: string; version: number; status: string; qrToken: string; objectKey: string;
  assignmentVersion: number; photoVersion: number;
}
export interface SheetItem {
  sheetId: string; sha256: string; candidateId: string | null; shiftId: ShiftId; status: string;
  batchId: string; sheetRef: string; readVersion: number;
}
export interface ManifestItem { sheetRef: string; sha256: string; status: string }
export interface ScoreItem {
  sheetId: string; candidateId: string; shiftId: ShiftId; keyVersion: number; raw: string;
  correct: number; wrong: number; blank: number; dropped: number;
}
export interface NormalisationVersion {
  version: number; reason: string; keyVersions: Record<string, number>;
  overall: { mean: string; sd: string };
  shifts: Partial<Record<ShiftId, { mean: string; sd: string; n: number }>>;
}
export interface VerifyResponse {
  valid: boolean; status: string; cardVersion: number; candidateId: string; maskedName: string;
  centreName: string; shiftId: ShiftId; seatNo: number; reason: string | null;
}

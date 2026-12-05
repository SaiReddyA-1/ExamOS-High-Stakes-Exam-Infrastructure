// Shapes copied from TASKS.md "Contracts". Replace with imports from @ph/contracts
// once P0-B2 merges; the testkit must never import service code.

export type ShiftId = "S1" | "S2" | "S3";
export const SHIFT_IDS: readonly ShiftId[] = ["S1", "S2", "S3"];

export type Rng = () => number;

export interface SeatCapacity { general: number; ground: number; scribe: number }

export interface CentreInput {
  centreId: string;
  name: string;
  address: string;
  district: string;
  shifts: Record<ShiftId, SeatCapacity>;
}

export interface KeyItem { questionNo: number; accepted: string[]; dropped?: boolean }

// Decimal strings with at most 2 places, for example "1", "-0.25", "0".
export interface Marking { correct: string; wrong: string; blank: string }

export interface AssignmentLine {
  candidateId: string;
  centreId: string;
  shiftId: string;
  seatNo: number;
  status?: string;
}

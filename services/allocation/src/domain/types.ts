// Types of the pure allocation model. No database, clock or broker types here.

export type ShiftId = "S1" | "S2" | "S3";
export type SeatType = "general" | "ground" | "scribe";

export const SHIFTS: readonly ShiftId[] = ["S1", "S2", "S3"];
export const SEAT_TYPES: readonly SeatType[] = ["general", "ground", "scribe"];

export interface ApplicantIn {
  candidateId: string;
  districtPrefs: readonly [string, string, string];
  needGround: boolean;
  needScribe: boolean;
  /** UTC, fixed width (YYYY-MM-DDTHH:MM:SS.ffffffZ), so text order is time order. */
  appliedAt: string;
}

export interface CentreIn {
  centreId: string;
  district: string;
}

/** One open seat of an active centre. Capacity is the number of these rows. */
export interface SeatIn {
  centreId: string;
  shiftId: ShiftId;
  seatNo: number;
  seatType: SeatType;
}

export interface AllocationInput {
  applicants: readonly ApplicantIn[];
  centres: readonly CentreIn[];
  seats: readonly SeatIn[];
}

/** 1 to 3: the district preference that was met; 4: a district outside the preferences. */
export type PrefRank = 1 | 2 | 3 | 4;

export interface AssignmentOut {
  candidateId: string;
  centreId: string;
  shiftId: ShiftId;
  seatNo: number;
  seatType: SeatType;
  prefRank: PrefRank;
}

export type UnplacedReason = "no_scribe_seat" | "no_ground_seat" | "no_general_seat";

export interface UnplacedOut {
  candidateId: string;
  reason: UnplacedReason;
}

export interface AllocationResult {
  /** sorted by candidateId */
  assignments: AssignmentOut[];
  /** sorted by candidateId */
  unplaced: UnplacedOut[];
}

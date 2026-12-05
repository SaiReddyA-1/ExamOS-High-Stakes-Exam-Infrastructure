// What a scenario seeded and observed itself. Outside checks compare the system's
// exports against this, never against the system's own idea of what it should hold.
import type { CentreInput, KeyItem, Marking, SeatCapacity, ShiftId } from "@ph/testkit";

export interface AllocationRunRecord {
  runId: string;
  kind: "full" | "amendment";
  storedHash: string;          // resultHash the service reported (run status or allocation.completed)
  exportHash: string;          // assignmentHash the runner computed from the export right after the run
  inputHash?: string;
  inputEpoch?: number;         // the runner's own count of input changes when the run started (G11)
}

export interface ProbeCandidate {
  candidateId: string;
  dob?: string;
  name?: string;
  phone?: string;
  orderIds: string[];
  sheetIds: string[];
  qrTokens: string[];
  objects: { bucket: string; key: string }[];
}

// The profile the runner itself sent for a candidate (POST /applications).
export interface ApplicantRecord {
  dob: string;
  needs: { groundFloor: boolean; scribe: boolean };
  feeCategory: "general" | "waived";
}

// An order the runner paid (or chose not to pay) and what it expects of it (INV1).
export interface PayerRecord {
  candidateId: string;
  orderId: string;
  expectPaid: boolean;
  declinedFirst: boolean;      // the first attempt was declined on purpose, so two attempts are expected
}

// A batch the runner asked a hub to upload (INV4). expectComplete: every manifest entry must end stored.
export interface UploadRecord {
  hubId: string;
  batchRef: string;
  shiftId: ShiftId;
  candidateIds: string[];
  expectComplete: boolean;
}

// A key version the runner published: the content is the runner's, only the number comes from scoring (INV5, INV7).
export interface KeyRecord {
  shiftId: ShiftId;
  keyVersion: number;
  items: KeyItem[];
  marking: Marking;
  final: boolean;
}

export interface World {
  capacities: Record<string, Partial<Record<ShiftId, SeatCapacity>>>;
  candidateIds: string[];
  applicants: Record<string, ApplicantRecord>;
  allocationRuns: AllocationRunRecord[];
  payers: PayerRecord[];
  uploads: UploadRecord[];
  keys: KeyRecord[];
  revisions: number[];         // revision numbers the scenario built, oldest first
  snapshotHashes: Record<number, string>;   // sha256 of each snapshot file when its revision was approved (G10)
  inputEpoch: number;          // bumped whenever the runner registers applicants or seeds centres
  finalRevisions: number[];    // the revisions built after final keys (kind final or correction): every entry must be normalised and ranked
  manualAnswers: Record<string, string>;   // sheetId to answers keyed by a reviewer (no readable image)
  normalisationOverrides: Record<number, Partial<Record<ShiftId, { mean: string; sd: string }>>>;
  mustScore: { candidateId: string; shiftId: ShiftId }[];   // present candidates whose sheet must be released and scored (INV4)
  cardsExpectedFor: string[];  // candidates that must hold exactly one valid admit card
  expectedDeadLetters: Record<string, number>;   // dead-letter queue name to the count the scenario causes on purpose
  probe: { a: ProbeCandidate; b: ProbeCandidate } | null;
  qrTokens: string[];          // tokens that must be valid now
  oldQrTokens: string[];       // replaced or withdrawn tokens that must verify as invalid
  notes: Record<string, unknown>;
}

export function newWorld(): World {
  return {
    capacities: {}, candidateIds: [], applicants: {}, allocationRuns: [], payers: [], uploads: [], keys: [], revisions: [], finalRevisions: [], snapshotHashes: {}, inputEpoch: 0,
    manualAnswers: {}, normalisationOverrides: {}, mustScore: [], cardsExpectedFor: [], expectedDeadLetters: {},
    probe: null, qrTokens: [], oldQrTokens: [], notes: {},
  };
}

export function rememberCentres(world: World, centres: readonly CentreInput[]): void {
  for (const c of centres) world.capacities[c.centreId] = { ...c.shifts };
}

export function probeCandidate(candidateId: string, extra: Partial<ProbeCandidate> = {}): ProbeCandidate {
  return { candidateId, orderIds: [], sheetIds: [], qrTokens: [], objects: [], ...extra };
}

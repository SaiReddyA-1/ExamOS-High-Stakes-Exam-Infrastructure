// What a scenario seeded and observed itself. Outside checks compare the system's
// exports against this, never against the system's own idea of what it should hold.
import type { CentreInput, SeatCapacity, ShiftId } from "@ph/testkit";

export interface AllocationRunRecord {
  runId: string;
  kind: "full" | "amendment";
  storedHash: string;          // resultHash the service reported (run status or allocation.completed)
  exportHash: string;          // assignmentHash the runner computed from the export right after the run
  inputHash?: string;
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

export interface World {
  capacities: Record<string, Partial<Record<ShiftId, SeatCapacity>>>;
  candidateIds: string[];
  allocationRuns: AllocationRunRecord[];
  probe: { a: ProbeCandidate; b: ProbeCandidate } | null;
  qrTokens: string[];          // tokens that must be valid now
  oldQrTokens: string[];       // replaced or withdrawn tokens that must verify as invalid
  notes: Record<string, unknown>;
}

export function newWorld(): World {
  return { capacities: {}, candidateIds: [], allocationRuns: [], probe: null, qrTokens: [], oldQrTokens: [], notes: {} };
}

export function rememberCentres(world: World, centres: readonly CentreInput[]): void {
  for (const c of centres) world.capacities[c.centreId] = { ...c.shifts };
}

export function probeCandidate(candidateId: string, extra: Partial<ProbeCandidate> = {}): ProbeCandidate {
  return { candidateId, orderIds: [], sheetIds: [], qrTokens: [], objects: [], ...extra };
}

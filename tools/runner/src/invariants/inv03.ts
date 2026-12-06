// INV3: each confirmed candidate holds exactly one active seat or one unplaced row (never
// both, never neither), and the result hash recomputed by the runner from the export equals
// the stored hash, and is equal across runs on the same input. The seat must also be the
// right kind: a candidate the runner registered with an accessibility need holds a seat of
// a type that meets it (brief scenario 2, audit X1).
import { assignmentHash } from "@ph/testkit";
import type { AssignmentItem, Evidence, UnplacedItem } from "../contract-shapes.js";
import type { AllocationRunRecord, ApplicantRecord } from "../world.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export function evaluateCoverage(candidateIds: readonly string[], active: readonly AssignmentItem[], unplaced: readonly UnplacedItem[]): Evidence {
  const seats = new Map<string, number>();
  for (const r of active) seats.set(r.candidateId, (seats.get(r.candidateId) ?? 0) + 1);
  const unplacedSet = new Set(unplaced.map((u) => u.candidateId));
  const known = new Set(candidateIds);
  const bad: unknown[] = [];
  for (const id of candidateIds) {
    const n = seats.get(id) ?? 0;
    const isUnplaced = unplacedSet.has(id);
    if (n > 1) bad.push({ candidateId: id, problem: `${n} active seats` });
    else if (n === 1 && isUnplaced) bad.push({ candidateId: id, problem: "both a seat and an unplaced row" });
    else if (n === 0 && !isUnplaced) bad.push({ candidateId: id, problem: "neither a seat nor an unplaced row" });
  }
  for (const id of new Set([...seats.keys(), ...unplacedSet])) if (!known.has(id)) bad.push({ candidateId: id, problem: "not a candidate the runner created" });
  return evidence("runner-oracle", "one active seat or one unplaced row per confirmed candidate", candidateIds.length, bad);
}

// Scribe need: a scribe seat. Ground-floor need: a ground or scribe seat (scribe rooms are on
// the ground floor). Candidates with a need and no seat are reported by the scenario, not here.
export function seatMeetsNeeds(needs: ApplicantRecord["needs"], seatType: AssignmentItem["seatType"]): boolean {
  if (needs.scribe) return seatType === "scribe";
  if (needs.groundFloor) return seatType === "ground" || seatType === "scribe";
  return true;
}

export function evaluateAccessibility(applicants: Readonly<Record<string, ApplicantRecord>>, active: readonly AssignmentItem[]): Evidence {
  const bad: unknown[] = [];
  let checked = 0;
  for (const r of active) {
    const a = applicants[r.candidateId];
    if (!a || (!a.needs.scribe && !a.needs.groundFloor)) continue;
    checked++;
    if (!seatMeetsNeeds(a.needs, r.seatType)) bad.push({ candidateId: r.candidateId, needs: a.needs, seatType: r.seatType, centreId: r.centreId, shiftId: r.shiftId });
  }
  return evidence("runner-oracle", "accessibility needs the runner registered are met by the seat type", checked, bad);
}

function sameInputGroups(runs: readonly AllocationRunRecord[]): AllocationRunRecord[][] {
  const groups = new Map<string, AllocationRunRecord[]>();
  for (const r of runs.filter((x) => x.kind === "full")) {
    // Grouped by what the runner did (its input epoch), not by the service's own input hash.
    const k = r.inputEpoch !== undefined ? `epoch-${r.inputEpoch}` : r.inputHash ?? "same-input";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()];
}

export function evaluateHashes(runs: readonly AllocationRunRecord[], currentActiveHash: string): Evidence {
  const bad: unknown[] = [];
  for (const r of runs) if (r.storedHash !== r.exportHash) bad.push({ runId: r.runId, problem: "stored hash differs from the hash of the export", storedHash: r.storedHash, exportHash: r.exportHash });
  for (const group of sameInputGroups(runs)) {
    const hashes = new Set(group.map((r) => r.exportHash));
    if (hashes.size > 1) bad.push({ runs: group.map((r) => r.runId), problem: "full runs on the same input gave different results", hashes: [...hashes] });
    const inputs = new Set(group.filter((r) => r.inputEpoch !== undefined).map((r) => r.inputHash ?? ""));
    if (inputs.size > 1) bad.push({ runs: group.map((r) => r.runId), problem: "the service reported different input hashes for runs on the same input", hashes: [...inputs] });
  }
  const last = runs[runs.length - 1];
  if (last && last.storedHash !== currentActiveHash) bad.push({ runId: last.runId, problem: "current active assignments differ from the last run's stored hash", currentActiveHash });
  return evidence("runner-oracle", "result hash recomputed by the runner (stored, across runs, current)", runs.length, bad);
}

export async function checkInv3(env: CheckEnv): Promise<CheckOutput> {
  let active: AssignmentItem[];
  let unplaced: UnplacedItem[];
  try {
    [active, unplaced] = await Promise.all([env.api.allocation.assignments({ status: "active" }), env.api.allocation.unplaced()]);
    active = active.filter((r) => r.status === "active");
  } catch (err) {
    return { evidence: [], blockers: [`allocation export: ${errorText(err)}`] };
  }
  // Coverage asks "did allocation give everyone a seat or an unplaced row", so it needs an allocation: a run the
  // runner recorded, or rows in the export (a run that finished after the runner stopped waiting). Before any
  // allocation every candidate would be reported "neither", which blames allocation for a scenario that stopped
  // earlier (G1-lite S2 r3 and r4: 20,000 false violations after a quiesce error). That stop already fails the run.
  const allocated = env.world.allocationRuns.length > 0 || active.length > 0 || unplaced.length > 0;
  const coverage = env.world.candidateIds.length > 0 && allocated;
  const out: CheckOutput = {
    evidence: [
      // Without seeded candidates every exported row would look like a stranger (the invariants command).
      ...(coverage ? [evaluateCoverage(env.world.candidateIds, active, unplaced)] : []),
      evaluateHashes(env.world.allocationRuns, assignmentHash(active)),
      evaluateAccessibility(env.world.applicants, active),
    ],
    blockers: [],
  };
  if (env.world.candidateIds.length > 0 && !allocated) out.empty = "candidates were registered but allocation never ran in this scenario";
  else if (env.world.candidateIds.length === 0 && env.world.allocationRuns.length === 0) out.empty = "no seeded candidates or recorded allocation runs in ctx.world";
  return out;
}

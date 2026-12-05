// INV3: each confirmed candidate holds exactly one active seat or one unplaced row (never
// both, never neither), and the result hash recomputed by the runner from the export equals
// the stored hash, and is equal across runs on the same input.
import { assignmentHash } from "@ph/testkit";
import type { AssignmentItem, Evidence, UnplacedItem } from "../contract-shapes.js";
import type { AllocationRunRecord } from "../world.js";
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

function sameInputGroups(runs: readonly AllocationRunRecord[]): AllocationRunRecord[][] {
  const groups = new Map<string, AllocationRunRecord[]>();
  for (const r of runs.filter((x) => x.kind === "full")) {
    const k = r.inputHash ?? "same-input";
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
  const out: CheckOutput = {
    evidence: [evaluateCoverage(env.world.candidateIds, active, unplaced), evaluateHashes(env.world.allocationRuns, assignmentHash(active))],
    blockers: [],
  };
  if (env.world.candidateIds.length === 0 && env.world.allocationRuns.length === 0) out.empty = "no seeded candidates or recorded allocation runs in ctx.world";
  return out;
}

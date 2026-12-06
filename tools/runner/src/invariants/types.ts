// The PASS / FAIL / NA rule (RATING B6). One place, so every invariant is judged the same way:
// - FAIL: any check from any source found a violation (shown whatever the scenario).
// - PASS: no violation, at least one check ran over a non-empty population, every outside
//   source listed for the invariant ran over a non-empty population, and nothing blocked a check.
// - BLOCKED: a check crashed or could not run (service unreachable, route missing); it fails the scenario.
// - NA otherwise (not exercised, or not written yet), with the reason printed.
import type { ServiceClients } from "../clients/services.js";
import type { SimulatorClients } from "../clients/simulators.js";
import type { ServiceName } from "../config.js";
import type { Evidence, EvidenceSource, InvariantId, InvariantResult } from "../contract-shapes.js";
import type { ReadOnlyS3 } from "../s3.js";
import type { World } from "../world.js";

export interface InvariantDef {
  id: InvariantId;
  name: string;
  outside: EvidenceSource[];   // sources that must have run before PASS (TASKS.md evidence table)
  services: ServiceName[];     // whose self-checks count as (weak) evidence
}

export interface SelfCheckIndex {
  evidence: Map<InvariantId, Evidence[]>;
  problems: Map<ServiceName, string>;   // unreachable or malformed /ops/invariants
}

export interface CheckEnv {
  api: ServiceClients;
  sims: SimulatorClients;
  s3: ReadOnlyS3;
  world: World;
  selfChecks: SelfCheckIndex;
  candidateToken(candidateId: string): string;
  pendingRoutes?: readonly string[];   // RUNNER_PENDING_ROUTES: later-wave routes not built yet
}

// `lookup` names every route of a service, `scoring:/me/objections` one route and the paths below it.
export function isPendingRoute(pending: readonly string[] | undefined, service: ServiceName, path: string): boolean {
  const bare = path.split("?")[0] ?? path;
  return (pending ?? []).some((entry) => {
    const [svc, prefix] = entry.split(":", 2) as [string, string | undefined];
    if (svc !== service) return false;
    return prefix === undefined || bare === prefix || bare.startsWith(`${prefix}/`);
  });
}

export const pendingNote = (service: ServiceName, method: string, path: string) =>
  `${service} ${method} ${path} not checked: a later-wave route, not built yet (RUNNER_PENDING_ROUTES)`;

// What an outside check module returns before the rule is applied.
export interface CheckOutput {
  evidence: Evidence[];
  blockers: string[];          // reasons a check could not run completely (service unreachable, route missing)
  pending?: string;            // check not written yet
  empty?: string;              // why the population is empty, when it is
  notes?: string[];            // extra context shown with NA (missing self-checks)
}

export const NOT_EXERCISED = "not exercised by this scenario";

export function decide(def: InvariantDef, out: CheckOutput): InvariantResult {
  const base = { id: def.id, name: def.name, evidence: out.evidence };
  if (out.evidence.some((e) => e.violations > 0)) return { ...base, status: "FAIL" };
  // The general rule: a check that saw zero rows where the runner knows rows were expected checked nothing.
  const hollow = out.evidence.filter((e) => e.expectedRows !== undefined && e.expectedRows > 0 && e.checked === 0);
  if (hollow.length > 0) {
    return { ...base, status: "FAIL", failReason: `checked 0 where ${hollow.map((e) => `${e.expectedRows}`).join(", ")} row(s) were expected: ${hollow.map((e) => e.check).join("; ")}` };
  }
  const ran = (s: EvidenceSource) => out.evidence.some((e) => e.source === s && e.checked > 0);
  const missing = def.outside.filter((s) => !ran(s));
  const anyRan = out.evidence.some((e) => e.checked > 0);
  const notes = out.notes && out.notes.length > 0 ? { notes: out.notes } : {};
  if (!out.pending && out.blockers.length === 0 && missing.length === 0 && anyRan) return { ...base, ...notes, status: "PASS" };
  if (!out.pending && out.blockers.length > 0) return { ...base, ...notes, status: "BLOCKED", blockedReason: [...out.blockers, ...(out.notes ?? [])].join("; ") };
  return { ...base, ...notes, status: "NA", naReason: naReason(out, missing, anyRan) };
}

function naReason(out: CheckOutput, missing: EvidenceSource[], anyRan: boolean): string {
  const parts: string[] = [];
  if (out.pending) parts.push(out.pending);
  if (out.blockers.length > 0) parts.push(out.blockers.join("; "));
  if (parts.length === 0) {
    if (out.empty) parts.push(out.empty);
    else if (!anyRan) parts.push(NOT_EXERCISED);
    else parts.push(`no outside evidence from ${missing.join(", ")}`);
  }
  return [...parts, ...(out.notes ?? [])].join("; ");
}

export function evidence(source: EvidenceSource, check: string, checked: number, violations: unknown[], expectedRows?: number): Evidence {
  return { source, check, checked, violations: violations.length, sample: violations.slice(0, 5), ...(expectedRows !== undefined ? { expectedRows } : {}) };
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

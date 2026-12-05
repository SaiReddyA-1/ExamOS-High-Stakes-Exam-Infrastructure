// INV2: no centre and shift over capacity. The runner pages the assignment export and
// counts active seats per centre, shift and seat type against the capacities it seeded
// itself (ctx.world), and checks no seat number is used twice in a centre and shift.
import type { AssignmentItem, Evidence } from "../contract-shapes.js";
import type { World } from "../world.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export function evaluateSeatNumbers(rows: readonly AssignmentItem[]): Evidence {
  const seen = new Map<string, string>();
  const dup: unknown[] = [];
  for (const r of rows) {
    const k = `${r.centreId}|${r.shiftId}|${r.seatNo}`;
    const other = seen.get(k);
    if (other !== undefined) dup.push({ centreId: r.centreId, shiftId: r.shiftId, seatNo: r.seatNo, candidates: [other, r.candidateId] });
    else seen.set(k, r.candidateId);
  }
  return evidence("public-api", "assignment export: no seat number twice in a centre and shift", rows.length, dup);
}

export function evaluateCapacity(rows: readonly AssignmentItem[], capacities: World["capacities"]): Evidence {
  const counts = new Map<string, number>();
  const unknown: unknown[] = [];
  for (const r of rows) {
    const cap = capacities[r.centreId]?.[r.shiftId];
    if (!cap) { unknown.push({ candidateId: r.candidateId, centreId: r.centreId, shiftId: r.shiftId, problem: "centre or shift not seeded" }); continue; }
    const k = `${r.centreId}|${r.shiftId}|${r.seatType}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const over: unknown[] = [...unknown];
  for (const [k, n] of counts) {
    const [centreId, shiftId, seatType] = k.split("|") as [string, "S1" | "S2" | "S3", "general" | "ground" | "scribe"];
    const capacity = capacities[centreId]?.[shiftId]?.[seatType] ?? 0;
    if (n > capacity) over.push({ centreId, shiftId, seatType, assigned: n, capacity });
  }
  return evidence("runner-oracle", "active seats per centre, shift and seat type within seeded capacity", rows.length, over);
}

export async function checkInv2(env: CheckEnv): Promise<CheckOutput> {
  let rows: AssignmentItem[];
  try {
    rows = (await env.api.allocation.assignments({ status: "active" })).filter((r) => r.status === "active");
  } catch (err) {
    return { evidence: [], blockers: [`assignment export: ${errorText(err)}`] };
  }
  const out: CheckOutput = { evidence: [evaluateSeatNumbers(rows)], blockers: [] };
  if (Object.keys(env.world.capacities).length === 0) {
    out.empty = "no seeded capacities in ctx.world, so the capacity oracle cannot run";
    out.evidence.push(evidence("runner-oracle", "active seats per centre, shift and seat type within seeded capacity", 0, []));
  } else {
    out.evidence.push(evaluateCapacity(rows, env.world.capacities));
  }
  return out;
}

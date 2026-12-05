// Collects GET /ops/invariants from every service. A service checking its own database is
// the weakest evidence: it can make an invariant FAIL, but never PASS on its own.
import { z } from "zod";
import type { ServiceClients } from "../clients/services.js";
import type { ServiceName } from "../config.js";
import { INVARIANT_IDS } from "../contract-shapes.js";
import type { Evidence, InvariantId } from "../contract-shapes.js";
import { errorText } from "./types.js";
import type { SelfCheckIndex } from "./types.js";

const selfCheckSchema = z.array(z.object({
  id: z.enum(INVARIANT_IDS as [InvariantId, ...InvariantId[]]),
  name: z.string(),
  ok: z.boolean(),
  checked: z.number().int().nonnegative(),
  violations: z.number().int().nonnegative(),
  sample: z.array(z.unknown()).default([]),
}));

export function indexSelfChecks(results: { service: ServiceName; body?: unknown; error?: string }[]): SelfCheckIndex {
  const index: SelfCheckIndex = { evidence: new Map(), problems: new Map() };
  for (const r of results) {
    if (r.error !== undefined) { index.problems.set(r.service, r.error); continue; }
    const parsed = selfCheckSchema.safeParse(r.body);
    if (!parsed.success) { index.problems.set(r.service, "malformed /ops/invariants response"); continue; }
    for (const c of parsed.data) {
      // ok=false with a zero count is still a reported violation.
      const ev: Evidence = { source: "service-self-check", check: `${r.service}: ${c.name}`, checked: c.checked, violations: c.ok ? c.violations : Math.max(1, c.violations), sample: c.sample.slice(0, 5) };
      index.evidence.set(c.id, [...(index.evidence.get(c.id) ?? []), ev]);
    }
  }
  return index;
}

export async function collectSelfChecks(api: ServiceClients): Promise<SelfCheckIndex> {
  const entries = Object.entries(api) as [ServiceName, ServiceClients[ServiceName]][];
  const results = await Promise.all(entries.map(async ([service, client]) => {
    try {
      return { service, body: await client.selfChecks() };
    } catch (err) {
      return { service, error: errorText(err) };
    }
  }));
  return indexSelfChecks(results);
}

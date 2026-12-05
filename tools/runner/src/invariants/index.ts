// Runs every invariant module and applies the PASS / FAIL / NA rule. Outside checks exist
// for INV1 to INV5, INV7, INV8 and INV10; INV6 and INV9 are typed stubs that report NA (and
// FAIL if a self-check finds a violation) until P2-F writes them.
import type { InvariantId, InvariantResult } from "../contract-shapes.js";
import { INVARIANTS } from "./catalog.js";
import { checkInv1 } from "./inv01.js";
import { checkInv2 } from "./inv02.js";
import { checkInv3 } from "./inv03.js";
import { checkInv4 } from "./inv04.js";
import { checkInv5 } from "./inv05.js";
import { checkInv7 } from "./inv07.js";
import { checkInv8 } from "./inv08.js";
import { checkInv10 } from "./inv10.js";
import { decide, errorText } from "./types.js";
import type { CheckEnv, CheckOutput, InvariantDef } from "./types.js";

type Check = (env: CheckEnv) => Promise<CheckOutput>;

const pending = (owner: string): Check => async () => ({ evidence: [], blockers: [], pending: `outside check not written yet (${owner})` });

export const CHECKS: Record<InvariantId, Check> = {
  INV1: checkInv1,
  INV2: checkInv2,
  INV3: checkInv3,
  INV4: checkInv4,
  INV5: checkInv5,
  INV6: pending("P2-F"),
  INV7: checkInv7,
  INV8: checkInv8,
  INV9: pending("P2-F"),
  INV10: checkInv10,
};

function withSelfChecks(def: InvariantDef, env: CheckEnv, out: CheckOutput): CheckOutput {
  const own = env.selfChecks.evidence.get(def.id) ?? [];
  const missing = def.services.filter((s) => env.selfChecks.problems.has(s));
  const problems = missing.length > 0 ? [`self-check unavailable from ${missing.join(", ")}`] : [];
  // A missing self-check does not block PASS (outside evidence decides), but it is shown when NA.
  return { ...out, notes: [...(out.notes ?? []), ...problems], evidence: [...out.evidence, ...own] };
}

export async function checkInvariant(def: InvariantDef, env: CheckEnv, check: Check = CHECKS[def.id]): Promise<InvariantResult> {
  let out: CheckOutput;
  try {
    out = await check(env);
  } catch (err) {
    out = { evidence: [], blockers: [`check crashed: ${errorText(err)}`] };
  }
  return decide(def, withSelfChecks(def, env, out));
}

// INV10 runs alone, after the others: its probes send a candidate token to /control/reset,
// and if a role check were broken that reset must not wipe data another check is reading.
export async function checkAllInvariants(env: CheckEnv): Promise<InvariantResult[]> {
  const first = await Promise.all(INVARIANTS.filter((d) => d.id !== "INV10").map((def) => checkInvariant(def, env)));
  const last = await Promise.all(INVARIANTS.filter((d) => d.id === "INV10").map((def) => checkInvariant(def, env)));
  const all = [...first, ...last];
  return INVARIANTS.map((d) => all.find((r) => r.id === d.id) as InvariantResult);
}

export { INVARIANTS } from "./catalog.js";
export { collectSelfChecks, indexSelfChecks } from "./self-checks.js";
export { decide, NOT_EXERCISED } from "./types.js";
export type { CheckEnv, CheckOutput, InvariantDef, SelfCheckIndex } from "./types.js";

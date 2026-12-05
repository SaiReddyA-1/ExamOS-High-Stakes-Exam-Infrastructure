// Runs every invariant module and applies the PASS / FAIL / NA rule. Wave 0 has outside
// checks for INV2, INV3 and INV10; the others are typed stubs that report NA (and FAIL if a
// self-check finds a violation) until P1-G and P2-F write their outside checks.
import type { InvariantId, InvariantResult } from "../contract-shapes.js";
import { INVARIANTS } from "./catalog.js";
import { checkInv2 } from "./inv02.js";
import { checkInv3 } from "./inv03.js";
import { checkInv10 } from "./inv10.js";
import { decide, errorText } from "./types.js";
import type { CheckEnv, CheckOutput, InvariantDef } from "./types.js";

type Check = (env: CheckEnv) => Promise<CheckOutput>;

const pending = (owner: string): Check => async () => ({ evidence: [], blockers: [], pending: `outside check not written yet (${owner})` });

export const CHECKS: Record<InvariantId, Check> = {
  INV1: pending("P1-G"),
  INV2: checkInv2,
  INV3: checkInv3,
  INV4: pending("P1-G"),
  INV5: pending("P1-G"),
  INV6: pending("P2-F"),
  INV7: pending("P2-F"),
  INV8: pending("P2-F"),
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

export async function checkAllInvariants(env: CheckEnv): Promise<InvariantResult[]> {
  return Promise.all(INVARIANTS.map((def) => checkInvariant(def, env)));
}

export { INVARIANTS } from "./catalog.js";
export { collectSelfChecks, indexSelfChecks } from "./self-checks.js";
export { decide, NOT_EXERCISED } from "./types.js";
export type { CheckEnv, CheckOutput, InvariantDef, SelfCheckIndex } from "./types.js";

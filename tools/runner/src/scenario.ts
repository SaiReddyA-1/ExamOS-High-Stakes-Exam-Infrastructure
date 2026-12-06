// The scenario interface and the frame that runs one scenario: quiet queues, reset,
// seed and act (the scenario), quiet again, check every invariant, judge.
import { mulberry32, seedFrom } from "@ph/testkit";
import type { Rng } from "@ph/testkit";
import type { Chaos } from "./chaos.js";
import type { ServiceClients } from "./clients/services.js";
import type { SimulatorClients } from "./clients/simulators.js";
import { UnreachableError } from "./clients/http.js";
import type { RunnerClock } from "./clock.js";
import type { RunnerConfig } from "./config.js";
import type { InvariantId, InvariantResult } from "./contract-shapes.js";
import type { RunnerEnv, Tokens } from "./env.js";
import { createExpect } from "./expect.js";
import type { Expect } from "./expect.js";
import { checkAllInvariants, collectSelfChecks } from "./invariants/index.js";
import type { Log } from "./log.js";
import { resetAll } from "./reset.js";
import type { ReadOnlyS3 } from "./s3.js";
import { realNow, waitFor } from "./time.js";
import { newWorld } from "./world.js";
import type { World } from "./world.js";

export type { InvariantId };
export type Scale = "small" | "medium" | "full";
export type ScenarioId = number | "chaos";

export interface Ctx {
  seed: number;
  rng: Rng;
  scale: Scale;
  api: ServiceClients;
  sims: SimulatorClients;
  chaos: Chaos;
  clock: RunnerClock;
  s3: ReadOnlyS3;
  tokens: Tokens;
  log: Log;
  waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs: number, label?: string): Promise<T>;
  // timeoutMs: a longer wait for a step that queues a known large amount of work (default QUIESCE_TIMEOUT_MS).
  quiesce(timeoutMs?: number): Promise<void>;
  expect: Expect;
  world: World;
  config: RunnerConfig;
}

export interface Scenario {
  id: ScenarioId;
  title: string;
  level: "minimum" | "strong" | "outstanding";
  mustHold: InvariantId[];        // invariants this scenario exercises; each must come back PASS, not NA
  run(ctx: Ctx): Promise<{ faults: string[]; evidence: Record<string, number | string> }>;
}

export type ScenarioResult = "PASS" | "FAIL" | "MISSING";

export interface ScenarioOutcome {
  id: ScenarioId;
  title: string;
  level: Scenario["level"] | "unknown";
  seed: number;
  scale: Scale;
  faults: string[];
  evidence: Record<string, number | string>;
  mustHold: InvariantId[];
  invariants: InvariantResult[];
  result: ScenarioResult;
  reasons: string[];
  durationMs: number;
}

// A scenario passes only if its own assertions pass, no invariant is FAIL, and every
// invariant in mustHold is PASS (an NA there means the scenario did not prove what it claims).
export function judge(mustHold: readonly InvariantId[], invariants: readonly InvariantResult[], runError: string | null): { result: ScenarioResult; reasons: string[] } {
  const reasons: string[] = [];
  if (runError) reasons.push(runError);
  for (const inv of invariants) if (inv.status === "FAIL") reasons.push(inv.failReason ? `${inv.id} FAIL: ${inv.failReason}` : `${inv.id} FAIL`);
  for (const inv of invariants) if (inv.status === "BLOCKED") reasons.push(`${inv.id} blocked: ${inv.blockedReason ?? "a check could not run"}`);
  for (const id of mustHold) {
    const inv = invariants.find((i) => i.id === id);
    if (!inv) reasons.push(`${id} was not checked`);
    else if (inv.status === "NA") reasons.push(`${id} must hold but is n/a: ${inv.naReason ?? "no evidence"}`);
  }
  return { result: reasons.length === 0 ? "PASS" : "FAIL", reasons };
}

export function missingOutcome(id: ScenarioId, seed: number, scale: Scale): ScenarioOutcome {
  return {
    id, title: "(scenario module not written yet)", level: "unknown", seed, scale, faults: [], evidence: {}, mustHold: [],
    invariants: [], result: "MISSING", reasons: ["no scenario module registered for this id"], durationMs: 0,
  };
}

export function buildCtx(env: RunnerEnv, chaos: Chaos, seed: number, scale: Scale, scenarioId: ScenarioId): Ctx {
  return {
    seed, scale, chaos,
    rng: mulberry32(seedFrom(seed, "scenario", scenarioId)),
    api: env.api, sims: env.sims, clock: env.clock, s3: env.s3, tokens: env.tokens, log: env.log,
    waitFor: (fn, timeoutMs, label) => waitFor(fn, timeoutMs, label),
    quiesce: async (timeoutMs) => { await env.quiesce(timeoutMs); },
    expect: createExpect(),
    world: newWorld(),
    config: env.config,
  };
}

async function prepare(env: RunnerEnv, seed: number): Promise<string | null> {
  try {
    await env.quiesce();
  } catch (err) {
    return `queues not quiet before reset: ${err instanceof Error ? err.message : String(err)}`;
  }
  const r = await resetAll(env.api, env.sims, seed, env.mgmt, env.s3);
  // A component that answered and failed to reset is fatal; an unreachable one is logged
  // (wave 1 stacks run only the services a scenario needs).
  const fatal = r.failed.filter((f) => !f.reason.includes("unreachable"));
  for (const f of r.failed) env.log("reset skipped", { component: f.name, reason: f.reason });
  return fatal.length > 0 ? `reset failed: ${fatal.map((f) => `${f.name} (${f.reason})`).join("; ")}` : null;
}

export async function runScenario(scenario: Scenario, env: RunnerEnv, seed: number, scale: Scale): Promise<ScenarioOutcome> {
  const start = realNow();
  const ctx = buildCtx(env, await env.chaos(), seed, scale, scenario.id);
  let runError = await prepare(env, seed);
  let faults: string[] = [];
  let ev: Record<string, number | string> = {};
  if (!runError) {
    try {
      ({ faults, evidence: ev } = await scenario.run(ctx));
      await env.quiesce();
    } catch (err) {
      runError = err instanceof UnreachableError ? `component down during the run: ${err.message}` : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
  }
  const invariants = await checkAllInvariants({
    api: env.api, sims: env.sims, s3: env.s3, world: ctx.world, selfChecks: await collectSelfChecks(env.api), candidateToken: env.tokens.candidate, pendingRoutes: env.config.pendingRoutes,
  });
  const { result, reasons } = judge(scenario.mustHold, invariants, runError);
  return {
    id: scenario.id, title: scenario.title, level: scenario.level, seed, scale, faults, evidence: ev,
    mustHold: scenario.mustHold, invariants, result, reasons, durationMs: realNow() - start,
  };
}

// The `invariants` command: every check against the current state, with an empty world.
export async function checkCurrentState(env: RunnerEnv): Promise<InvariantResult[]> {
  return checkAllInvariants({
    api: env.api, sims: env.sims, s3: env.s3, world: newWorld(), selfChecks: await collectSelfChecks(env.api), candidateToken: env.tokens.candidate, pendingRoutes: env.config.pendingRoutes,
  });
}

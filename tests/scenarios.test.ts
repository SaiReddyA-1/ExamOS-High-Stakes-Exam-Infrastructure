// Runs the same scenario modules as the runner, so the automated test and the runner
// cannot drift apart (PLAN.md G). Needs the stack: on the host run it with a slot
// environment (`stack.mjs --slot <n> exec -- npm.cmd run test:scenarios`), in compose with
// `docker compose run --rm tests`. SCENARIO_SEED overrides the seed (default 42),
// SCENARIO_SELECTOR the scenarios (default all), SCENARIO_SCALE the scale (default small).
import { describe, expect, it } from "vitest";
import { createLog, createRunnerEnv, formatScoreboard, loadRunnerConfig, resolveSelector, runScenario, SCENARIOS } from "../tools/runner/src/index.js";
import type { Scale } from "../tools/runner/src/index.js";

const seed = Number(process.env.SCENARIO_SEED ?? 42);
const selector = process.env.SCENARIO_SELECTOR ?? "all";
const scale = (["small", "medium", "full"].includes(process.env.SCENARIO_SCALE ?? "") ? process.env.SCENARIO_SCALE : "small") as Scale;
const wanted = new Set(resolveSelector(selector));
const scenarios = SCENARIOS.filter((s) => wanted.has(s.id));

describe(`scenarios (seed ${seed})`, () => {
  if (scenarios.length === 0) it.todo("no scenario modules registered yet (P1-G adds them)");
  for (const scenario of scenarios) {
    it(`scenario ${scenario.id}: ${scenario.title}`, async () => {
      const env = createRunnerEnv(loadRunnerConfig(), createLog(false));
      try {
        const outcome = await runScenario(scenario, env, seed, scale);
        // The scoreboard row is the failure message, with the seed to reproduce it.
        expect(outcome.result, formatScoreboard([outcome], { selector: String(scenario.id), seed, scale, verbose: true })).toBe("PASS");
      } finally {
        env.close();
      }
    }, 1_800_000);
  }
});

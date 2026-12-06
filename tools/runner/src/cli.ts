// Runner command line:
//   scenario <n|all|minimum|strong|outstanding|chaos> [--seed 42] [--scale small|medium|full] [--verbose] [--json] [--report <file>]
//   seed --profile demo [--seed 42]
//   trace <traceId>
//   invariants [--verbose] [--json]
// Exit code: 0 when everything asked for passed, 1 on any failure, 2 on a usage error.
import { parseArgs } from "node:util";
import { loadRunnerConfig } from "./config.js";
import { createRunnerEnv } from "./env.js";
import type { RunnerEnv } from "./env.js";
import { createLog, out } from "./log.js";
import { buildInvariantsReport, buildReport, buildRunRecord, writeReport } from "./report.js";
import { checkCurrentState, missingOutcome, runScenario } from "./scenario.js";
import type { Scale, ScenarioOutcome } from "./scenario.js";
import { findScenario, resolveSelector, SelectorError } from "./scenarios/index.js";
import { seedDemo } from "./seed.js";
import { formatInvariantTable, formatScoreboard } from "./scoreboard.js";
import { traceAcross } from "./trace.js";

const USAGE = `usage:
  runner scenario <n|all|minimum|strong|outstanding|chaos> [--seed 42] [--scale small|medium|full] [--verbose] [--json] [--report <file>]
  runner seed --profile demo
  runner trace <traceId>
  runner invariants [--verbose] [--json]`;

class UsageError extends Error {
  override name = "UsageError";
}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      seed: { type: "string", default: "42" },
      scale: { type: "string", default: "small" },
      profile: { type: "string" },
      verbose: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      report: { type: "string" },
    },
  });
  const seed = Number(values.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new UsageError(`--seed must be an integer from 0 to 4294967295, got ${values.seed}`);
  if (!["small", "medium", "full"].includes(values.scale)) throw new UsageError(`--scale must be small, medium or full, got ${values.scale}`);
  return { command: positionals[0], arg: positionals[1], seed, scale: values.scale as Scale, profile: values.profile, verbose: values.verbose, json: values.json, report: values.report };
}

async function scenarioCommand(env: RunnerEnv, selector: string, seed: number, scale: Scale, verbose: boolean, json: boolean, reportFile?: string): Promise<number> {
  const outcomes: ScenarioOutcome[] = [];
  for (const id of resolveSelector(selector)) {
    const s = findScenario(id);
    env.log(s ? `scenario ${id}: ${s.title}` : `scenario ${id}: not written yet`);
    outcomes.push(s ? await runScenario(s, env, seed, scale) : missingOutcome(id, seed, scale));
  }
  out(formatScoreboard(outcomes, { selector, seed, scale, verbose }));
  if (json) writeReport(buildReport(outcomes, selector, seed, scale));
  if (reportFile) writeReport(buildRunRecord(buildReport(outcomes, selector, seed, scale), env.config.commit), reportFile);
  return outcomes.every((o) => o.result === "PASS") ? 0 : 1;
}

async function invariantsCommand(env: RunnerEnv, verbose: boolean, json: boolean): Promise<number> {
  const results = await checkCurrentState(env);
  out(formatInvariantTable(results, verbose));
  if (json) writeReport(buildInvariantsReport(results));
  return results.some((r) => r.status === "FAIL") ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const a = parse(argv);
  const env = createRunnerEnv(loadRunnerConfig(), createLog(a.verbose));
  try {
    switch (a.command) {
      case "scenario":
        if (!a.arg) throw new UsageError("scenario needs a selector");
        return await scenarioCommand(env, a.arg, a.seed, a.scale, a.verbose, a.json, a.report);
      case "invariants":
        return await invariantsCommand(env, a.verbose, a.json);
      case "trace":
        if (!a.arg) throw new UsageError("trace needs a trace id");
        out(await traceAcross(env.api, a.arg));
        return 0;
      case "seed":
        if (a.profile !== "demo") throw new UsageError("seed needs --profile demo");
        return await seedDemo(env, a.seed);
      default:
        throw new UsageError(a.command ? `unknown command "${a.command}"` : "no command");
    }
  } finally {
    env.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err: unknown) => {
    const usage = err instanceof UsageError || err instanceof SelectorError || (err as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
    process.stderr.write(`runner: ${err instanceof Error ? err.message : String(err)}\n${usage ? `${USAGE}\n` : ""}`);
    process.exitCode = usage ? 2 : 1;
  },
);

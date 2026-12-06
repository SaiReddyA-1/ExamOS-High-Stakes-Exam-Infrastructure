// --json: runner-report.json in the current directory (git-ignored), for the docs table.
// --report <file>: the same report as one run record (format, commit), written where the caller asks, for the
// saved run data in docs/proof/runs. No machine paths and no wall-clock timestamps in either: the seed and
// selector reproduce the run, and the caller that starts the run records when it ran.
import { writeFileSync } from "node:fs";
import type { InvariantResult } from "./contract-shapes.js";
import type { Scale, ScenarioOutcome } from "./scenario.js";
import { countStatuses } from "./scoreboard.js";

export interface RunnerReport {
  selector: string;
  seed: number;
  scale: Scale;
  passed: number;
  total: number;
  invariantTotals: { hold: number; fail: number; na: number; blocked: number };
  scenarios: ScenarioOutcome[];
}

export function buildReport(outcomes: ScenarioOutcome[], selector: string, seed: number, scale: Scale): RunnerReport {
  return {
    selector, seed, scale,
    passed: outcomes.filter((o) => o.result === "PASS").length,
    total: outcomes.length,
    invariantTotals: countStatuses(outcomes.flatMap((o) => o.invariants as InvariantResult[])),
    scenarios: outcomes,
  };
}

export interface RunRecord extends RunnerReport {
  format: "examos-run/1";
  /** git commit of the code that ran (RUNNER_COMMIT), or null when the caller did not say */
  commit: string | null;
}

export function buildRunRecord(report: RunnerReport, commit: string | null): RunRecord {
  return { format: "examos-run/1", commit, ...report };
}

export function buildInvariantsReport(results: InvariantResult[]): { command: "invariants"; invariantTotals: RunnerReport["invariantTotals"]; invariants: InvariantResult[] } {
  return { command: "invariants", invariantTotals: countStatuses(results), invariants: results };
}

export function writeReport(report: unknown, file = "runner-report.json"): void {
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

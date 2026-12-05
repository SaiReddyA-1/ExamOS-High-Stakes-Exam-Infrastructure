// --json: runner-report.json in the current directory (git-ignored), for the docs table.
// No machine paths and no wall-clock timestamps: the seed and selector reproduce the run.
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

export function buildInvariantsReport(results: InvariantResult[]): { command: "invariants"; invariantTotals: RunnerReport["invariantTotals"]; invariants: InvariantResult[] } {
  return { command: "invariants", invariantTotals: countStatuses(results), invariants: results };
}

export function writeReport(report: unknown, file = "runner-report.json"): void {
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

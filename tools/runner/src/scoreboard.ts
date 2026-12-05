// Scoreboard text exactly as PLAN.md G.1. The runner never prints "10/10": an invariant a
// scenario did not exercise is n/a, not a pass.
import type { Evidence, InvariantResult } from "./contract-shapes.js";
import type { Scale, ScenarioOutcome } from "./scenario.js";
import { formatSeconds } from "./time.js";

const W = { id: 4, title: 38, faults: 41, invariants: 26, result: 8, time: 5 };

export function fit(text: string, width: number): string {
  const max = width - 1; // keep at least one space before the next column
  const t = text.length > max ? `${text.slice(0, max - 3)}...` : text;
  return t.padEnd(width);
}

export interface Counts { hold: number; fail: number; na: number; blocked: number }

export function countStatuses(results: readonly InvariantResult[]): Counts {
  return {
    hold: results.filter((r) => r.status === "PASS").length,
    fail: results.filter((r) => r.status === "FAIL").length,
    na: results.filter((r) => r.status === "NA").length,
    blocked: results.filter((r) => r.status === "BLOCKED").length,
  };
}

export const countsText = (c: Counts) => `${c.hold} hold, ${c.fail} fail, ${c.na} n/a${c.blocked > 0 ? `, ${c.blocked} blocked` : ""}`;

export function formatHeader(seed: number, scale: Scale): string {
  return `ParikshaHub scenario runner   seed ${seed}   scale ${scale}   stack: 8 services, 7 worker kinds, 5 simulators\n\n`
    + ` ${"#".padEnd(W.id)}${"Scenario".padEnd(W.title)}${"Faults injected".padEnd(W.faults)}${"Invariants".padEnd(W.invariants)}${"Result".padEnd(W.result)}${"Time".padStart(W.time)}`;
}

export function formatRow(o: ScenarioOutcome): string {
  const faults = o.faults.length > 0 ? o.faults.join(", ") : o.result === "MISSING" ? "" : "none";
  const inv = o.result === "MISSING" ? "not run" : countsText(countStatuses(o.invariants));
  const time = o.result === "MISSING" ? "" : formatSeconds(o.durationMs);
  const row = ` ${String(o.id).padEnd(W.id)}${fit(o.title, W.title)}${fit(faults, W.faults)}${inv.padEnd(W.invariants)}${o.result.padEnd(W.result)}${time.padStart(W.time)}`.trimEnd();
  if (o.result === "PASS") return row;
  return [row, ...o.reasons.map((r) => `      why: ${r}`)].join("\n");
}

function evidenceLine(e: Evidence): string {
  return `            ${e.source.padEnd(19)}${e.check}: checked ${e.checked}, violations ${e.violations}`;
}

export function formatInvariantDetail(r: InvariantResult): string {
  const status = r.status === "NA" ? "n/a" : r.status === "BLOCKED" ? "blocked" : r.status;
  const why = r.status === "NA" ? r.naReason ?? "no evidence" : r.status === "BLOCKED" ? r.blockedReason ?? "a check could not run" : r.status === "FAIL" ? r.failReason : undefined;
  const head = `      ${r.id.padEnd(6)}${status.padEnd(status === "blocked" ? 8 : 6)}${r.name}${why ? `   (${why})` : ""}`;
  const lines = r.evidence.map(evidenceLine);
  for (const n of r.notes ?? []) lines.push(`            note: ${n}`);
  for (const e of r.evidence) if (e.violations > 0 && e.sample.length > 0) lines.push(`              sample: ${JSON.stringify(e.sample).slice(0, 400)}`);
  return [head, ...lines].join("\n");
}

export function formatVerbose(o: ScenarioOutcome): string {
  const ev = Object.entries(o.evidence).map(([k, v]) => `${k} ${v}`).join(", ");
  const lines = o.invariants.map(formatInvariantDetail);
  if (ev) lines.unshift(`      scenario evidence: ${ev}`);
  return lines.join("\n");
}

export function formatSummary(outcomes: readonly ScenarioOutcome[], selector: string, seed: number, scale: Scale): string {
  const passed = outcomes.filter((o) => o.result === "PASS").length;
  const total = countStatuses(outcomes.flatMap((o) => o.invariants));
  const missing = outcomes.filter((o) => o.result === "MISSING").length;
  const scaleArg = scale === "small" ? "" : ` --scale ${scale}`;
  const missingText = missing > 0 ? ` ${missing} not written yet.` : "";
  return ` Summary: ${passed} of ${outcomes.length} passed.${missingText} Invariant results: ${countsText(total)} (n/a = not exercised by that scenario${total.blocked > 0 ? ", blocked = a check could not run and fails the scenario" : ""}). Reproduce: runner scenario ${selector} --seed ${seed}${scaleArg}`;
}

export function formatScoreboard(outcomes: readonly ScenarioOutcome[], opts: { selector: string; seed: number; scale: Scale; verbose: boolean }): string {
  const rows = outcomes.map((o) => (opts.verbose && o.result !== "MISSING" ? `${formatRow(o)}\n${formatVerbose(o)}` : formatRow(o)));
  return [formatHeader(opts.seed, opts.scale), ...rows, formatSummary(outcomes, opts.selector, opts.seed, opts.scale)].join("\n");
}

// The `invariants` command: one row per invariant.
export function formatInvariantTable(results: readonly InvariantResult[], verbose: boolean): string {
  const head = `ParikshaHub invariant check (current state, no scenario: ctx.world is empty)\n\n ${"Invariant".padEnd(11)}${"Status".padEnd(8)}${"Name".padEnd(52)}Evidence or reason`;
  const rows = results.map((r) => {
    const status = r.status === "NA" ? "n/a" : r.status === "BLOCKED" ? "blocked" : r.status;
    const why = r.status === "NA" ? (r.naReason ?? "") : r.status === "BLOCKED" ? (r.blockedReason ?? "") : r.evidence.map((e) => `${e.source} ${e.checked}/${e.violations}`).join(", ");
    const row = ` ${r.id.padEnd(11)}${status.padEnd(8)}${fit(r.name, 52)}${why}`;
    return verbose ? [row, ...r.evidence.map(evidenceLine)].join("\n") : row;
  });
  return [head, ...rows, ` Invariant results: ${countsText(countStatuses(results))}`].join("\n");
}

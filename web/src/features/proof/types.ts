/** Shapes of the two static files written by tools/scripts/export-proof.mjs. */

export type Verdict = "PASS" | "FAIL" | "BLOCKED" | "NA";

export interface ProofItem {
  id: string;
  kind: "scenario" | "requirement" | "invariant";
  title: string;
  expected: string;
  level: "minimum" | "strong" | "outstanding" | null;
  verdict: Verdict;
  evidence: string;
  seed: number | null;
  ranAt: string | null;
  note: string | null;
}

export interface ProofNumber {
  id: string;
  label: string;
  value: number;
  unit: string;
  /** A value that must be matched exactly (rows written, cards, tests). */
  target?: number | null;
  /** A ceiling the value must stay under. */
  cap?: number;
  targetText: string;
  context?: string;
  source: string;
}

export interface RequirementsFile {
  sources: { ledgerRuns: number; runnerReport: boolean };
  items: ProofItem[];
  numbers: ProofNumber[];
}

export interface LedgerRun {
  at: string;
  suite: string;
  package: string | null;
  commit: string | null;
  expected: string | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  files: number | null;
  durationS: number | null;
  result: "PASS" | "FAIL" | "INFRA" | "UNKNOWN";
  note: string | null;
  failures: string[];
}

export interface LedgerFile {
  runs: LedgerRun[];
  totals: { runs: number; pass: number; fail: number; infra: number };
  first: string | null;
  last: string | null;
}

/** One entry of a service's GET /ops/invariants answer. */
export interface SelfCheckRow {
  id: string;
  name: string;
  ok: boolean;
  checked: number;
  violations: number;
}

/** scenario-runs.json, written by tools/scripts/export-proof.mjs. */
export interface ScenarioInvariant {
  id: string;
  status: "hold" | "fail" | "blocked" | "na";
  title: string;
  rowsChecked: number;
  violations: number;
  checks: number;
}

export interface ScenarioRun {
  scenario: string;
  title: string;
  seed: number | null;
  scale: string | null;
  commit: string | null;
  at: string;
  source: string;
  verdict: "PASS" | "FAIL" | "BLOCKED";
  durationS: number | null;
  faultsText: string;
  faults: { name: string; count: number }[];
  invariantTotals: { hold: number; fail: number; na: number; blocked: number };
  invariants: ScenarioInvariant[];
  evidence: Record<string, string | number>;
  reasons: string[];
}

export interface ScenarioRunsFile {
  format: string;
  note: string;
  totals: { runs: number; pass: number; fail: number; blocked: number };
  runs: ScenarioRun[];
}

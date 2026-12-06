#!/usr/bin/env node
// Export the data behind the /proof page into web/public/proof/.
//
//   node tools/scripts/export-proof.mjs [--ledger <TEST-LEDGER.jsonl>] [--report <runner-report.json>]
//
// Reads the run ledger (one JSON object per line) and the latest runner report if one exists, strips
// machine paths and anything personal, and writes ledger.json and requirements.json. The page only
// reads those two files. Nothing here is invented: a requirement with no run behind it is "NA".
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function firstExisting(list) {
  return list.filter(Boolean).find((p) => existsSync(p));
}

const ledgerPath = firstExisting([
  arg("ledger"),
  process.env.PROOF_LEDGER,
  join(root, "final-plan", "TEST-LEDGER.jsonl"),
  join(root, "..", "final-plan", "TEST-LEDGER.jsonl"),
  join(root, "..", "..", "final-plan", "TEST-LEDGER.jsonl"),
]);
const reportPath = firstExisting([
  arg("report"),
  process.env.PROOF_RUNNER_REPORT,
  join(root, "runner-report.json"),
  join(root, "tools", "runner", "runner-report.json"),
]);

// ---------- cleaning ----------

const PATH_RE = /(?:[A-Za-z]:[\\/][^\s"',;)]*|\/(?:Users|home|tmp|var)\/[^\s"',;)]*)/g;
const clean = (s) =>
  typeof s === "string"
    ? s.replace(PATH_RE, "[path]").replace(/\s{2,}/g, " ").trim()
    : s;

function readLedger() {
  if (!ledgerPath) return [];
  return readFileSync(ledgerPath, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toRun(e) {
  return {
    at: e.at,
    suite: clean(e.suite),
    package: clean(e.pkg ?? null),
    commit: e.commit ?? null,
    expected: clean(e.expected ?? null),
    passed: num(e.passed),
    failed: num(e.failed),
    skipped: num(e.skipped),
    total: num(e.total),
    files: num(e.files),
    durationS: num(e.durationS),
    result: ["PASS", "FAIL", "INFRA"].includes(e.result) ? e.result : "UNKNOWN",
    note: clean(e.note ?? null),
    failures: Array.isArray(e.failures) ? e.failures.slice(0, 8).map(clean) : [],
  };
}

const runs = readLedger()
  .map(toRun)
  .filter((r) => r.at && r.suite)
  .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

const latest = (suite) => [...runs].reverse().find((r) => r.suite === suite) ?? null;

// ---------- verdicts ----------

const verdictOf = (run) => (!run ? "NA" : run.result === "PASS" ? "PASS" : run.result === "FAIL" ? "FAIL" : "BLOCKED");
// A seed is read from the run note; when the latest note omits it, the nearest earlier run of the same suite supplies it.
const seedOf = (run) => {
  if (!run) return null;
  const same = runs.filter((r) => r.suite === run.suite && Date.parse(r.at) <= Date.parse(run.at)).reverse();
  for (const r of same) {
    const m = r.note?.match(/seed\s+(\d+)/i);
    if (m) return Number(m[1]);
  }
  return null;
};
const counts = (run) => (run && run.total !== null && run.passed !== null ? `${run.passed} of ${run.total} tests passed` : null);

function fromRun(run, label) {
  if (!run) return { verdict: "NA", evidence: `${label}: no run recorded yet`, ranAt: null, seed: null, note: null, commit: null };
  const bits = [label, counts(run), run.commit ? `commit ${run.commit}` : null].filter(Boolean);
  return { verdict: verdictOf(run), evidence: bits.join(", "), ranAt: run.at, seed: seedOf(run), note: run.note, commit: run.commit };
}

// ---------- runner report (optional) ----------

let report = null;
if (reportPath) {
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {
    report = null;
  }
}
const reportScenario = (id) => report?.scenarios?.find((s) => String(s.id) === String(id)) ?? null;

const scenarioId = (id) => (id === "chaos" ? "Chaos" : `S${id}`);

function scenarioItem(id, title, expected, level) {
  const rs = reportScenario(id);
  if (rs) {
    const evid = Object.entries(rs.evidence ?? {})
      .slice(0, 4)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    return {
      id: scenarioId(id), kind: "scenario", title, expected, level,
      verdict: rs.result === "PASS" ? "PASS" : rs.result === "FAIL" ? "FAIL" : "NA",
      evidence: `Scenario runner report${evid ? `: ${evid}` : ""}`,
      seed: num(rs.seed), ranAt: null, note: clean((rs.reasons ?? []).join("; ")) || null,
    };
  }
  const run = latest(`scenario-${id}`);
  return { id: scenarioId(id), kind: "scenario", title, expected, level, ...fromRun(run, "Scenario runner, full stack") };
}

const scenarios = [
  scenarioItem(1, "Pay once despite gateway faults",
    "A timed-out payment is charged once, the same success callback arriving twice (one an hour late) confirms once, and a candidate sees only their own data.", "minimum"),
  scenarioItem(2, "Seat allocation: needs met, rerun identical",
    "No centre is over capacity, every ground-floor and scribe need is met, nobody is left unplaced beside a usable free seat, and the same input gives the same result.", "minimum"),
  scenarioItem(4, "Admit cards with a worker killed",
    "Every candidate ends with exactly one valid card and one PDF, even though a worker is killed halfway.", "minimum"),
  scenarioItem(7, "Upload breaks and resumes, batch sent twice",
    "A broken upload resumes, a batch sent twice stores each sheet once, and nothing in the manifest is lost.", "minimum"),
  scenarioItem(10, "Revised key: three answers changed, one question dropped",
    "Every mark is rescored at the final key, normalised and published as a new numbered revision with an explanation.", "minimum"),
  scenarioItem("chaos", "Restarts of infrastructure and a service mid flow",
    "After the broker, database and payments service are restarted during the flows above, every invariant still holds.", "strong"),
];

// Scenarios 7 and 10 have integration coverage but no runner run: say so, never upgrade it to a pass.
const NOT_THROUGH_RUNNER = {
  S7: ["scanning-int-scenario7", "Integration suite of the same flow"],
  S10: ["scoring-int", "Scoring integration suite"],
};
for (const s of scenarios) {
  const alt = NOT_THROUGH_RUNNER[s.id];
  if (s.verdict === "NA" && alt) {
    const run = latest(alt[0]);
    const c = counts(run);
    s.evidence = `Not yet run through the scenario runner. ${alt[1]}: ${c ?? "no run recorded"} (supporting evidence only)`;
    s.ranAt = run?.at ?? null;
  }
  if (s.verdict === "NA" && s.id === "Chaos") s.evidence = "Written, not yet run";
}

// ---------- requirements, each tied to the suite that proves it ----------

function req(id, title, expected, suite, label) {
  return { id, kind: "requirement", title, expected, level: null, ...fromRun(latest(suite), label) };
}

const requirements = [
  req("R-FI1", "Each applicant pays the fee once",
    "A gateway timeout and duplicate callbacks never create a second charge; a forged callback is refused.", "payments-int", "Payments integration suite"),
  req("R-CO1", "A centre is never over capacity",
    "Capacity is enforced by the database: a seat that does not exist cannot be assigned, and a seat has one holder.", "allocation-int", "Allocation integration suite"),
  req("R-CO4", "Allocation is identical when run again",
    "The same applicants and centres give the same result hash, and the 900,000 run fits the 160 MB heap cap.", "allocation-900k-dry-run", "Allocation scale suite"),
  req("R-AC1", "Admit cards survive a killed worker",
    "Exactly one valid card and PDF per candidate, no duplicate event, even with a worker killed or a message lost.", "admitcard-int", "Admit card integration suite"),
  req("R-SC1", "No scanned sheet is lost or stored twice",
    "A truncated upload stays missing until resumed; the same batch twice stores each sheet once.", "scanning-int", "Scanning integration suite"),
  req("R-EX2", "A changed key rescores every mark",
    "Marks equal an independent exact-arithmetic recomputation; rebuilding a revision gives the same bytes.", "scoring-int", "Scoring integration suite"),
  req("R-PL1", "No message is lost across broker restarts",
    "Rows committed with their event are published exactly once; duplicates are absorbed; a poison message is dead-lettered.", "platform-int", "Platform integration suite"),
  req("R-RG1", "A candidate sees only their own application",
    "Twenty concurrent submits make one application; unknown id and wrong secret get the same answer; the sixth wrong attempt is limited.", "registration-int", "Registration integration suite"),
  req("R-UT1", "The pure rules are proven by unit tests",
    "Payment confirm order, allocation rule, scoring, retry classes and the runner's own verdicts.", "repo-check", "Type check, lints and unit tests"),
];

// ---------- invariants ----------

const INVARIANTS = [
  ["INV1", "Fee charged once, upheld objection refunded once"],
  ["INV2", "No centre and shift over capacity"],
  ["INV3", "One seat per candidate, rerun identical"],
  ["INV4", "No sheet lost or scored twice"],
  ["INV5", "Every mark traces to image, key and normalisation"],
  ["INV6", "Published only when fully scored, never early"],
  ["INV7", "No silent change between revisions"],
  ["INV8", "Replaced card invalid everywhere"],
  ["INV9", "Everyone notified, never twice on a channel"],
  ["INV10", "Nobody sees another person's data"],
];

function invariantItems() {
  const passFromNote = new Map();
  const s1 = latest("scenario-1");
  if (s1?.result === "PASS") {
    for (const m of (s1.note ?? "").matchAll(/(INV\d+) PASS/g)) passFromNote.set(m[1], s1);
  }
  const best = new Map();
  for (const sc of report?.scenarios ?? []) {
    for (const inv of sc.invariants ?? []) {
      const prev = best.get(inv.id);
      const rank = { FAIL: 4, BLOCKED: 3, PASS: 2, NA: 1 };
      if (!prev || (rank[inv.status] ?? 0) > (rank[prev.inv.status] ?? 0)) best.set(inv.id, { inv, sc });
    }
  }
  return INVARIANTS.map(([id, title]) => {
    const base = { id, kind: "invariant", title, level: null };
    const b = best.get(id);
    if (b) {
      const ev = (b.inv.evidence ?? []).map((e) => `${e.source}: ${e.checked} checked, ${e.violations} violations`).join("; ");
      return { ...base, expected: "Zero violations, judged from outside evidence on a non-empty population.", verdict: b.inv.status,
        evidence: `Scenario runner, scenario ${b.sc.id}${ev ? `: ${ev}` : ""}`, seed: num(b.sc.seed), ranAt: null,
        note: clean(b.inv.failReason ?? b.inv.blockedReason ?? b.inv.naReason ?? null) };
    }
    const run = passFromNote.get(id);
    if (run) {
      return { ...base, expected: "Zero violations, judged from outside evidence on a non-empty population.", verdict: "PASS",
        evidence: "Scenario runner, scenario 1, outside evidence", seed: seedOf(run), ranAt: run.at, note: null };
    }
    return { ...base, expected: "Zero violations, judged from outside evidence on a non-empty population.", verdict: "NA",
      evidence: "Not exercised by any run recorded so far", seed: null, ranAt: null, note: null };
  });
}

// ---------- numbers (README.md "Numbers measured" and docs/TESTING.md only) ----------

const numbers = [
  { id: "alloc-900k", label: "Seat allocation, 900,000 applicants, first run", value: 65, unit: "s",
    target: null, targetText: "No time limit is stated in the brief. The design target is to finish inside the 160 MB heap cap.",
    source: "README.md, Numbers measured (dry run on host processes, 16 GB laptop)" },
  { id: "alloc-900k-rerun", label: "Same input run again, rows written", value: 0, unit: "rows", target: 0, targetText: "0 rows written on an identical rerun",
    context: "Rerun took 24.5 s; verify took about 17 s.", source: "README.md, Numbers measured" },
  { id: "heap", label: "Peak heap during the 900,000 run", value: 118, unit: "MB", cap: 160, targetText: "At most 160 MB (the container heap cap)",
    context: "Three readings: 99 MB (run), 118 MB (rerun), 115 MB (verify). The worst is shown.", source: "README.md, Numbers measured; docs/TESTING.md, allocation scale suite" },
  { id: "alloc-20k", label: "Seat allocation, 20,000 applicants, first run", value: 1.61, unit: "s", target: null,
    targetText: "No fixed target. Identical rerun took 0.18 s with 0 rows written.", source: "README.md, Numbers measured (measured before the final allocation round; the suite still passes)" },
  { id: "cards", label: "Admit cards with one worker killed at 40%", value: 1000, unit: "cards", target: 1000, targetText: "Exactly 1,000 distinct valid cards, 1,000 PDFs, 1,000 events, no duplicates",
    context: "Result: exactly 1,000 of each, no duplicates.", source: "README.md, Numbers measured; admitcard integration suite" },
  { id: "unit", label: "Unit tests passing", value: 840, unit: "tests", target: 840, targetText: "All passing (34 files)",
    source: "README.md and docs/TESTING.md, last npm run check" },
];

// ---------- write ----------

const outDir = join(root, "web", "public", "proof");
mkdirSync(outDir, { recursive: true });

const at = (r) => r.at;
const ledgerOut = {
  runs,
  totals: {
    runs: runs.length,
    pass: runs.filter((r) => r.result === "PASS").length,
    fail: runs.filter((r) => r.result === "FAIL").length,
    infra: runs.filter((r) => r.result === "INFRA").length,
  },
  first: runs.length ? at(runs[0]) : null,
  last: runs.length ? at(runs[runs.length - 1]) : null,
};
const reqOut = {
  sources: { ledgerRuns: runs.length, runnerReport: Boolean(report) },
  items: [...scenarios, ...requirements, ...invariantItems()],
  numbers,
};

writeFileSync(join(outDir, "ledger.json"), `${JSON.stringify(ledgerOut, null, 1)}\n`, "utf8");
writeFileSync(join(outDir, "requirements.json"), `${JSON.stringify(reqOut, null, 1)}\n`, "utf8");
console.log(`proof export: ${runs.length} runs, ${reqOut.items.length} items, runner report ${report ? "used" : "absent"}`);

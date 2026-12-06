// Result lookups under load (PLAN.md I.3): 90% valid pairs, 5% wrong date of birth, 5% unknown id.
// The stages run one after the other at a constant arrival rate, so each one has its own latency and error numbers.
import http from "k6/http";
import { Rate } from "k6/metrics";
import { BASE, COUNT, candidateId, dobOf, json, prepare, stagesOf, summaryOf } from "./lib.js";

const RATES = (__ENV.STAGES || "100,250,500,1000,2000,3000").split(",").map(Number);
const callErrors = new Rate("call_errors");
const { scenarios, thresholds } = stagesOf(RATES, "lookup");

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
  discardResponseBodies: false,
};

export function setup() {
  prepare();
  return {};
}

function pick() {
  const kind = Math.random();
  const n = 1 + Math.floor(Math.random() * COUNT);
  if (kind < 0.9) return { id: candidateId(n), dob: dobOf(n), expect: 200 };
  if (kind < 0.95) return { id: candidateId(n), dob: dobOf(n + 1), expect: 404 };
  return { id: candidateId(5000000 + Math.floor(Math.random() * 4000000)), dob: dobOf(n), expect: 404 };
}

export function lookup() {
  const p = pick();
  const res = http.post(`${BASE}/api/lookup/public/results/lookup`, JSON.stringify({ candidateId: p.id, dob: p.dob }), json);
  let ok = res.status === p.expect;
  if (ok && p.expect === 200) ok = res.body.indexOf('"published":true') !== -1;
  callErrors.add(!ok);
}

export function handleSummary(data) {
  const s = summaryOf(data, RATES, "lookup.js");
  return {
    stdout: s.text,
    "/results/lookup-summary.json": JSON.stringify({ script: "lookup.js", at: new Date().toISOString(), count: COUNT, stages: s.rows, knee: s.knee }, null, 2),
  };
}

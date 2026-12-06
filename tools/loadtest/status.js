// Candidate status reads (the page that polls while a card is generating), signed in as different candidates.
import http from "k6/http";
import { Rate } from "k6/metrics";
import { BASE, COUNT, candidateId, prepare, stagesOf, summaryOf, token } from "./lib.js";

const RATES = (__ENV.STAGES || "50,100,250,500,1000").split(",").map(Number);
const callErrors = new Rate("call_errors");
const { scenarios, thresholds } = stagesOf(RATES, "status");

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export function setup() {
  prepare();
  return {};
}

export function status() {
  const id = candidateId(1 + Math.floor(Math.random() * COUNT));
  const res = http.get(`${BASE}/api/lookup/me/status`, { headers: { Authorization: `Bearer ${token(id, "candidate")}` } });
  callErrors.add(res.status !== 200);
}

export function handleSummary(data) {
  const s = summaryOf(data, RATES, "status.js");
  return {
    stdout: s.text,
    "/results/status-summary.json": JSON.stringify({ script: "status.js", at: new Date().toISOString(), count: COUNT, stages: s.rows, knee: s.knee }, null, 2),
  };
}

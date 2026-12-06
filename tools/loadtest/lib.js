import crypto from "k6/crypto";
import encoding from "k6/encoding";
import http from "k6/http";

export const BASE = __ENV.BASE_URL || "http://web";
export const COUNT = Number(__ENV.COUNT || 100000);
export const STAGE_SECONDS = Number(__ENV.STAGE_SECONDS || 60);
// Development value of the compose file, not a secret.
const JWT_SECRET = __ENV.JWT_SECRET || "dev-only-jwt";

const b64 = (obj) => encoding.b64encode(JSON.stringify(obj), "rawurl");

/** HS256 token, the same shape the services sign. */
export function token(sub, role) {
  const iat = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, role, iat, exp: iat + 8 * 3600 });
  const sig = crypto.hmac("sha256", JWT_SECRET, `${head}.${body}`, "base64rawurl");
  return `${head}.${body}.${sig}`;
}

export const candidateId = (n) => `C${String(n).padStart(7, "0")}`;

/** The contract: candidate n has date of birth 1990-01-01 plus (n mod 9000) days. */
export function dobOf(n) {
  return new Date(Date.UTC(1990, 0, 1) + (n % 9000) * 86400000).toISOString().slice(0, 10);
}

export const json = { headers: { "Content-Type": "application/json" } };

/** Makes sure the synthetic results exist: skips the load when candidate 1 already reads as published. */
export function prepare() {
  if (__ENV.SKIP_PREPARE === "1") return;
  const probe = http.post(`${BASE}/api/lookup/public/results/lookup`, JSON.stringify({ candidateId: candidateId(1), dob: dobOf(1) }), json);
  if (probe.status === 200 && probe.json("published") === true) {
    console.log("synthetic results already loaded, skipping the load");
    return;
  }
  const res = http.post(
    `${BASE}/api/lookup/control/synthetic-revision`,
    JSON.stringify({ count: COUNT, seed: 42, publishAt: new Date(Date.now() - 3600 * 1000).toISOString() }),
    { headers: { "Content-Type": "application/json", Authorization: `Bearer ${token("loadtest", "controller")}` }, timeout: "300s" },
  );
  if (res.status !== 201) throw new Error(`synthetic revision failed: ${res.status} ${res.body}`);
  console.log(`loaded ${COUNT} synthetic results: ${res.body}`);
  // The revisions list is kept for one second by the service.
  return;
}

/** One scenario per stage: constant arrival rate for STAGE_SECONDS, started one after the other, tagged with its rate. */
export function stagesOf(rates, exec) {
  const scenarios = {};
  const thresholds = {};
  rates.forEach((rate, i) => {
    const name = `r${rate}`;
    scenarios[name] = {
      executor: "constant-arrival-rate",
      rate,
      timeUnit: "1s",
      duration: `${STAGE_SECONDS}s`,
      startTime: `${i * STAGE_SECONDS}s`,
      preAllocatedVUs: Math.max(10, Math.ceil(rate / 10)),
      maxVUs: Math.max(50, Math.min(rate * 2, 4000)),
      exec,
      tags: { stage: String(rate) },
      gracefulStop: "5s",
    };
    thresholds[`http_req_duration{stage:${rate}}`] = ["p(95)<200"];
    thresholds[`call_errors{stage:${rate}}`] = ["rate<0.01"];
    thresholds[`dropped_iterations{stage:${rate}}`] = ["count>=0"];
    thresholds[`http_reqs{stage:${rate}}`] = ["count>=0"];
  });
  return { scenarios, thresholds };
}

const f = (v, d = 1) => (v === undefined ? "n/a" : Number(v).toFixed(d));

/** A table row per stage and the knee: the first stage where p95 reaches 200 ms or errors reach 1%. */
export function summaryOf(data, rates, name) {
  const rows = [];
  let knee = null;
  for (const rate of rates) {
    const d = data.metrics[`http_req_duration{stage:${rate}}`];
    const e = data.metrics[`call_errors{stage:${rate}}`];
    const n = data.metrics[`http_reqs{stage:${rate}}`];
    const dropped = data.metrics[`dropped_iterations{stage:${rate}}`];
    const v = d ? d.values : {};
    const row = {
      targetPerSecond: rate,
      requests: n ? n.values.count : 0,
      achievedPerSecond: n ? Number((n.values.count / STAGE_SECONDS).toFixed(1)) : 0,
      dropped: dropped ? dropped.values.count : 0,
      p50: v.med, p95: v["p(95)"], p99: v["p(99)"], max: v.max,
      errorRate: e ? e.values.rate : undefined,
    };
    row.pass = row.p95 !== undefined && row.p95 < 200 && (row.errorRate ?? 1) < 0.01 && row.dropped === 0;
    if (knee === null && !row.pass) knee = rate;
    rows.push(row);
  }
  const lines = [
    `${name}: ${STAGE_SECONDS} s per stage, p95 under 200 ms, errors under 1%`,
    "target/s | achieved/s | dropped | p50 ms | p95 ms | p99 ms | max ms | error rate | verdict",
    ...rows.map((r) => `${r.targetPerSecond} | ${r.achievedPerSecond} | ${r.dropped} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.p99)} | ${f(r.max)} | ${f((r.errorRate ?? 0) * 100, 2)}% | ${r.pass ? "ok" : "over"}`),
    knee === null ? "knee: not reached" : `knee: first stage over a limit is ${knee} per second`,
  ];
  return { rows, knee, text: lines.join("\n") + "\n" };
}

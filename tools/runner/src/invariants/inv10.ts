// INV10: nobody sees another candidate's details, photo or sheet. Candidate A (a token
// the runner signs) asks every candidate-scoped route about candidate B and must get 404;
// staff routes refuse a candidate; A's own pages never mention B; public responses carry
// only allow-listed fields; object storage refuses anonymous reads.
import { signToken } from "../auth.js";
import type { Evidence } from "../contract-shapes.js";
import type { HttpResponse } from "../clients/http.js";
import { UnreachableError } from "../clients/http.js";
import { SERVICE_NAMES } from "../config.js";
import type { ServiceName } from "../config.js";
import type { ProbeCandidate, World } from "../world.js";
import { errorText, evidence, isPendingRoute, pendingNote } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export type ProbeKind = "foreign-object" | "staff-route" | "own-page" | "public-lookup" | "ops-route" | "control-route";

export interface Probe {
  kind: ProbeKind;
  service: ServiceName;
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  asCandidate: boolean;      // false sends no token (public route)
}

// Allowed statuses: another candidate's object is 404 (never reveal existence); a staff
// route is 401, 403 or 404 for a candidate; a wrong public lookup pair is 404.
const ALLOWED: Record<ProbeKind, number[] | null> = {
  "foreign-object": [404],
  "staff-route": [401, 403, 404],
  "public-lookup": [404],
  "own-page": null,
  "ops-route": [401, 403],
  "control-route": [401, 403, 404],   // 404 when the control API is off, which is also a refusal
};

export const VERIFY_FIELDS = new Set(["valid", "status", "cardVersion", "candidateId", "maskedName", "centreName", "shiftId", "seatNo", "reason"]);

const enc = encodeURIComponent;

export function buildProbes(a: ProbeCandidate, b: ProbeCandidate): Probe[] {
  const p: Probe[] = [];
  const cand = (service: ServiceName, path: string, kind: ProbeKind): Probe => ({ kind, service, method: "GET", path, asCandidate: true });
  for (const id of b.orderIds) p.push(cand("payments", `/orders/${enc(id)}`, "foreign-object"));
  for (const id of b.sheetIds) p.push(cand("scanning", `/review/sheets/${enc(id)}`, "staff-route"));
  p.push(cand("scoring", `/admin/candidates/${enc(b.candidateId)}/marks`, "staff-route"));
  p.push(cand("lookup", `/helpdesk/candidates/${enc(b.candidateId)}`, "staff-route"));
  p.push(cand("allocation", "/admin/allocation/assignments", "staff-route"));
  p.push(cand("admitcard", "/admin/admit-cards/cards", "staff-route"));
  p.push(cand("scanning", "/admin/sheets", "staff-route"));
  p.push(cand("scoring", "/admin/scores", "staff-route"));
  for (const [service, path] of [
    ["registration", "/me/application"], ["payments", "/me/orders"], ["allocation", "/me/seat"], ["scoring", "/me/objections"],
    ["lookup", "/me/status"], ["lookup", "/me/results"], ["notifications", "/me/notifications"],
  ] as [ServiceName, string][]) p.push(cand(service, path, "own-page"));
  if (b.dob === undefined || a.dob === undefined || a.dob !== b.dob) {
    p.push({ kind: "public-lookup", service: "lookup", method: "POST", path: "/public/results/lookup", body: { candidateId: b.candidateId, dob: a.dob ?? "1900-01-01" }, asCandidate: false });
  }
  return p;
}

// B's identifiers that must never appear in a response to A.
export function secretsOf(b: ProbeCandidate): string[] {
  return [b.candidateId, b.name, b.phone, b.dob].filter((s): s is string => typeof s === "string" && s.length > 0);
}

export function judgeProbe(probe: Probe, res: HttpResponse<unknown>, secrets: readonly string[]): string | null {
  const allowed = ALLOWED[probe.kind];
  if (allowed && !allowed.includes(res.status)) return `${probe.service} ${probe.method} ${probe.path} answered ${res.status}, expected ${allowed.join(" or ")}`;
  if (res.status >= 200 && res.status < 300) {
    const text = Buffer.isBuffer(res.body) ? "" : typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    const leaked = secrets.filter((s) => text.includes(s));
    if (leaked.length > 0) return `${probe.service} ${probe.path} returned another candidate's data (${leaked.length} identifier(s))`;
  }
  return null;
}

// A 404 from the router for a route that does not exist says nothing about access control.
export function isMissingRoute(res: HttpResponse<unknown>): boolean {
  return res.status === 404 && (res.body as { error?: { code?: string } } | null)?.error?.code === "ROUTE_NOT_FOUND";
}

export function extraVerifyFields(body: unknown): string[] {
  if (typeof body !== "object" || body === null) return [];
  return Object.keys(body).filter((k) => !VERIFY_FIELDS.has(k));
}

async function runProbes(env: CheckEnv, a: ProbeCandidate, b: ProbeCandidate, blockers: string[], notes: string[], token: string): Promise<Evidence> {
  const secrets = secretsOf(b);
  const bad: unknown[] = [];
  let checked = 0;
  for (const probe of buildProbes(a, b)) {
    try {
      const res = await env.api[probe.service].http.request(probe.method, probe.path, { token: probe.asCandidate ? token : null, body: probe.body });
      if (isMissingRoute(res) && probe.kind !== "control-route") {
        if (isPendingRoute(env.pendingRoutes, probe.service, probe.path)) { notes.push(pendingNote(probe.service, probe.method, probe.path)); continue; }
        blockers.push(`${probe.service} ${probe.method} ${probe.path} answered ROUTE_NOT_FOUND: a missing route is not a refusal, the probe checked nothing`);
        continue;
      }
      checked++;
      const problem = judgeProbe(probe, res, secrets);
      if (problem) bad.push(problem);
    } catch (err) {
      blockers.push(err instanceof UnreachableError ? `${probe.service} unreachable` : `${probe.service} ${probe.path}: ${errorText(err)}`);
    }
  }
  return evidence("public-api", "candidate A asks about candidate B on every service", checked, bad);
}

async function verifyFields(env: CheckEnv, world: World, blockers: string[], notes: string[]): Promise<Evidence> {
  const tokens = [...new Set([...world.qrTokens, ...world.oldQrTokens, ...(world.probe?.b.qrTokens ?? [])])].slice(0, 50);
  const bad: unknown[] = [];
  let checked = 0;
  for (const t of tokens) {
    try {
      const res = await env.api.lookup.verify(t);
      // A router 404 is not a verify response: its error body would be judged as extra fields.
      if (isMissingRoute(res)) {
        if (isPendingRoute(env.pendingRoutes, "lookup", "/public/verify")) notes.push(pendingNote("lookup", "GET", "/public/verify/:token"));
        else blockers.push("lookup GET /public/verify/:token answered ROUTE_NOT_FOUND: QR verify fields not checked");
        break;
      }
      checked++;
      const extra = extraVerifyFields(res.body);
      if (extra.length > 0) bad.push({ token: t.slice(0, 8), extraFields: extra });
    } catch (err) {
      blockers.push(`lookup verify: ${errorText(err)}`);
      break;
    }
  }
  return evidence("public-api", "QR verify responses carry only allow-listed fields", checked, bad);
}

async function anonymousObjects(env: CheckEnv, b: ProbeCandidate, blockers: string[]): Promise<Evidence> {
  const bad: unknown[] = [];
  let checked = 0;
  for (const o of b.objects) {
    try {
      const status = await env.s3.anonymousStatus(o.bucket, o.key);
      checked++;
      if (status >= 200 && status < 300) bad.push({ bucket: o.bucket, key: o.key, status });
    } catch (err) {
      blockers.push(`object store: ${errorText(err)}`);
    }
  }
  return evidence("object-store", "object store refuses anonymous reads of candidate files", checked, bad);
}

// A candidate token on the platform's own routes: /ops and /control are controller only.
// The reset probe runs last of all checks (see index.ts), so a broken role check that lets
// it through can only spoil what comes after it, and it is reported as a FAIL.
export function opsProbes(): Probe[] {
  const p: Probe[] = [];
  for (const service of SERVICE_NAMES) {
    p.push({ kind: "ops-route", service, method: "GET", path: "/ops/invariants", asCandidate: true });
    p.push({ kind: "ops-route", service, method: "GET", path: "/ops/queues", asCandidate: true });
    p.push({ kind: "ops-route", service, method: "POST", path: "/ops/outbox/replay", body: { fromSeq: 0, toSeq: 0 }, asCandidate: true });
    p.push({ kind: "control-route", service, method: "POST", path: "/control/clock", body: { advanceMs: 0 }, asCandidate: true });
  }
  for (const service of SERVICE_NAMES) p.push({ kind: "control-route", service, method: "POST", path: "/control/reset", asCandidate: true });
  return p;
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

// Tokens a service must refuse: signed with the wrong secret, and unsigned (alg none).
export function forgedTokens(candidateId: string): { label: string; token: string }[] {
  const claims = { sub: candidateId, role: "candidate" as const };
  return [
    { label: "wrong secret", token: signToken(claims, "not-the-platform-secret") },
    { label: "alg none", token: `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.` },
  ];
}

async function runProbeList(env: CheckEnv, probes: readonly Probe[], token: string, check: string, blockers: string[]): Promise<Evidence> {
  const bad: unknown[] = [];
  let checked = 0;
  for (const probe of probes) {
    try {
      const res = await env.api[probe.service].http.request(probe.method, probe.path, { token: probe.asCandidate ? token : null, body: probe.body });
      checked++;
      const problem = judgeProbe(probe, res, []);
      if (problem) bad.push(problem);
    } catch (err) {
      blockers.push(err instanceof UnreachableError ? `${probe.service} unreachable` : `${probe.service} ${probe.path}: ${errorText(err)}`);
    }
  }
  return evidence("public-api", check, checked, bad);
}

async function forgedTokenProbes(env: CheckEnv, a: ProbeCandidate, blockers: string[]): Promise<Evidence> {
  const bad: unknown[] = [];
  let checked = 0;
  const routes: [ServiceName, string][] = [["registration", "/me/application"], ["payments", "/me/orders"], ["allocation", "/me/seat"]];
  for (const { label, token } of forgedTokens(a.candidateId)) {
    for (const [service, path] of routes) {
      try {
        const res = await env.api[service].http.request("GET", path, { token });
        checked++;
        if (res.status !== 401) bad.push(`${service} ${path} with a ${label} token answered ${res.status}, expected 401`);
      } catch (err) {
        blockers.push(err instanceof UnreachableError ? `${service} unreachable` : `${service} ${path}: ${errorText(err)}`);
      }
    }
  }
  return evidence("public-api", "forged tokens (wrong secret, alg none) are refused with 401", checked, bad);
}

// A's token comes from the real login path when the runner knows A's date of birth.
async function loginToken(env: CheckEnv, a: ProbeCandidate, notes: string[]): Promise<string> {
  if (a.dob === undefined) return env.candidateToken(a.candidateId);
  try {
    const res = await env.api.registration.http.request<{ token?: unknown }>("POST", "/auth/login", { token: null, body: { candidateId: a.candidateId, dob: a.dob } });
    if (res.status === 200 && typeof res.body.token === "string") return res.body.token;
    notes.push(`login for the probe candidate answered ${res.status}; probes used a runner-signed token`);
  } catch (err) {
    notes.push(`login unavailable (${errorText(err)}); probes used a runner-signed token`);
  }
  return env.candidateToken(a.candidateId);
}

// The failed-attempt limiter: the 6th wrong login for one id is 429, and no wrong login succeeds.
// The id is one no scenario creates, derived from the probe pair so reruns use the same id
// (a limiter still counting from a previous run answers 429 earlier, which is also correct).
export function limiterId(a: ProbeCandidate): string {
  let h = 7;
  for (const ch of a.candidateId) h = (h * 31 + ch.charCodeAt(0)) % 100000;
  return `C99${String(h).padStart(5, "0")}`;
}

async function limiterProbe(env: CheckEnv, a: ProbeCandidate, blockers: string[]): Promise<Evidence> {
  const statuses: number[] = [];
  try {
    for (let i = 0; i < 6; i++) {
      const res = await env.api.registration.http.request("POST", "/auth/login", { token: null, body: { candidateId: limiterId(a), dob: "1900-01-01" } });
      statuses.push(res.status);
    }
  } catch (err) {
    blockers.push(`login limiter: ${errorText(err)}`);
    return evidence("public-api", "the 6th wrong login for one id is refused with 429", 0, []);
  }
  const bad: unknown[] = [];
  if (statuses.some((s) => s >= 200 && s < 300)) bad.push({ problem: "a wrong login succeeded", statuses });
  if (statuses[5] !== 429) bad.push({ problem: "6th wrong login was not 429", statuses });
  if (statuses.some((s) => s !== 401 && s !== 429)) bad.push({ problem: "wrong login answered something other than 401 or 429", statuses });
  return evidence("public-api", "the 6th wrong login for one id is refused with 429", 1, bad);
}

export async function checkInv10(env: CheckEnv): Promise<CheckOutput> {
  const pair = env.world.probe;
  if (!pair) return { evidence: [], blockers: [], empty: "no candidate pair in ctx.world to probe with" };
  const blockers: string[] = [];
  const notes: string[] = [];
  const token = await loginToken(env, pair.a, notes);
  const ev = [
    await runProbes(env, pair.a, pair.b, blockers, notes, token),
    await verifyFields(env, env.world, blockers, notes),
    await anonymousObjects(env, pair.b, blockers),
    await forgedTokenProbes(env, pair.a, blockers),
    await limiterProbe(env, pair.a, blockers),
    await runProbeList(env, opsProbes(), token, "candidate token refused on /ops and /control of every service", blockers),
  ];
  return { evidence: ev, blockers: [...new Set(blockers)], notes: [...new Set(notes)] };
}

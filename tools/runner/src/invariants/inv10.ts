// INV10: nobody sees another candidate's details, photo or sheet. Candidate A (a token
// the runner signs) asks every candidate-scoped route about candidate B and must get 404;
// staff routes refuse a candidate; A's own pages never mention B; public responses carry
// only allow-listed fields; object storage refuses anonymous reads.
import type { Evidence } from "../contract-shapes.js";
import type { HttpResponse } from "../clients/http.js";
import { UnreachableError } from "../clients/http.js";
import type { ServiceName } from "../config.js";
import type { ProbeCandidate, World } from "../world.js";
import { errorText, evidence } from "./types.js";
import type { CheckEnv, CheckOutput } from "./types.js";

export type ProbeKind = "foreign-object" | "staff-route" | "own-page" | "public-lookup";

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

export function extraVerifyFields(body: unknown): string[] {
  if (typeof body !== "object" || body === null) return [];
  return Object.keys(body).filter((k) => !VERIFY_FIELDS.has(k));
}

async function runProbes(env: CheckEnv, a: ProbeCandidate, b: ProbeCandidate, blockers: string[]): Promise<Evidence> {
  const token = env.candidateToken(a.candidateId);
  const secrets = secretsOf(b);
  const bad: unknown[] = [];
  let checked = 0;
  for (const probe of buildProbes(a, b)) {
    try {
      const res = await env.api[probe.service].http.request(probe.method, probe.path, { token: probe.asCandidate ? token : null, body: probe.body });
      checked++;
      const problem = judgeProbe(probe, res, secrets);
      if (problem) bad.push(problem);
    } catch (err) {
      blockers.push(err instanceof UnreachableError ? `${probe.service} unreachable` : `${probe.service} ${probe.path}: ${errorText(err)}`);
    }
  }
  return evidence("public-api", "candidate A asks about candidate B on every service", checked, bad);
}

async function verifyFields(env: CheckEnv, world: World, blockers: string[]): Promise<Evidence> {
  const tokens = [...new Set([...world.qrTokens, ...world.oldQrTokens, ...(world.probe?.b.qrTokens ?? [])])].slice(0, 50);
  const bad: unknown[] = [];
  let checked = 0;
  for (const t of tokens) {
    try {
      const res = await env.api.lookup.verify(t);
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

export async function checkInv10(env: CheckEnv): Promise<CheckOutput> {
  const pair = env.world.probe;
  if (!pair) return { evidence: [], blockers: [], empty: "no candidate pair in ctx.world to probe with" };
  const blockers: string[] = [];
  const ev = [
    await runProbes(env, pair.a, pair.b, blockers),
    await verifyFields(env, env.world, blockers),
    await anonymousObjects(env, pair.b, blockers),
  ];
  return { evidence: ev, blockers: [...new Set(blockers)] };
}

// Shared helpers for the allocation integration tests. They talk to the host processes of the
// slot over HTTP and the broker; the database is read directly only to assert constraints.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import amqplib from "amqplib";
import pg from "pg";
import { z } from "zod";
import { assignmentHash, DEFAULT_DISTRICTS, makeApplicant, mulberry32 } from "@ph/testkit";
import { initAuth, signToken } from "@ph/platform";

// Tests read the slot environment through zod, like loadConfig does for services.
const env = z
  .object({
    ALLOCATION_URL: z.string().min(1),
    DATABASE_URL: z.string().min(1),
    RABBITMQ_URL: z.string().min(1),
    JWT_SECRET: z.string().min(1),
  })
  .parse(process.env);

initAuth(env.JWT_SECRET);
export const CONTROLLER = signToken({ sub: "controller-test", role: "controller" });
export const candidateToken = (candidateId: string): string => signToken({ sub: candidateId, role: "candidate" });

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });

export interface Reply<T = unknown> {
  status: number;
  body: T;
}

export async function call<T = unknown>(method: string, path: string, body?: unknown, opts: { token?: string; headers?: Record<string, string> } = {}): Promise<Reply<T>> {
  const res = await fetch(`${env.ALLOCATION_URL}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${opts.token ?? CONTROLLER}`, ...(opts.headers ?? {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text === "" ? null : JSON.parse(text)) as T };
}

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined>, timeoutMs = 300_000, everyMs = 250): Promise<T> {
  const start = performance.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (performance.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

export async function count(query: string, params: unknown[] = []): Promise<number> {
  const r = await pool.query<Record<string, unknown>>(query, params);
  const row = r.rows[0];
  // The first column, whatever the query calls it (count(*) is named "count").
  return row === undefined ? 0 : Number(Object.values(row)[0] ?? 0);
}

export interface RunReply {
  runId: string;
  status: string;
  inputHash: string | null;
  resultHash: string | null;
  assigned: number;
  unplaced: number;
  written: number;
  superseded: number;
  durationMs: number | null;
  error: string | null;
}

export async function waitRun(runId: string, timeoutMs = 600_000): Promise<RunReply> {
  return waitFor(`run ${runId}`, async () => {
    const r = await call<RunReply>("GET", `/admin/allocation/runs/${runId}`);
    return r.body.status === "completed" || r.body.status === "failed" ? r.body : undefined;
  }, timeoutMs, 500);
}

export interface ExportItem {
  candidateId: string;
  version: number;
  centreId: string;
  shiftId: "S1" | "S2" | "S3";
  seatNo: number;
  seatType: "general" | "ground" | "scribe";
  status: string;
  runId: string;
}

export async function exportAll<T>(path: string, limit = 5000): Promise<{ items: T[]; pages: number }> {
  const items: T[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const q: string = cursor === null ? `?limit=${limit}` : `?limit=${limit}&cursor=${encodeURIComponent(cursor)}`;
    const r: Reply<{ items: T[]; nextCursor: string | null }> = await call("GET", `${path}${q}`);
    if (r.status !== 200) throw new Error(`export ${path} answered ${r.status}`);
    items.push(...r.body.items);
    cursor = r.body.nextCursor;
    pages += 1;
  } while (cursor !== null);
  return { items, pages };
}

export const hashOf = (items: readonly ExportItem[]): string => assignmentHash(items);

/** Application time of applicant i, scattered so time order is not id order (YYYY-MM-DDTHH:MM:SS+05:30). */
function appliedAtOf(i: number): string {
  const s = (i * 7919) % 2_000_000;
  const day = 1 + Math.floor(s / 86_400);
  const rest = s % 86_400;
  const p = (n: number) => String(n).padStart(2, "0");
  return `2026-10-${p(day)}T${p(Math.floor(rest / 3600))}:${p(Math.floor((rest % 3600) / 60))}:${p(rest % 60)}+05:30`;
}

export interface Seeded {
  candidateId: string;
  needGround: boolean;
  needScribe: boolean;
}

/** Publishes application.confirmed for n generated applicants, as registration would, and returns what it sent. */
export async function publishApplicants(n: number, seed: number, firstNo = 1): Promise<Seeded[]> {
  const rng = mulberry32(seed);
  const conn = await amqplib.connect(env.RABBITMQ_URL);
  const ch = await conn.createConfirmChannel();
  const sent: Seeded[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const no = firstNo + i;
      const a = makeApplicant(rng, no, { districts: DEFAULT_DISTRICTS, groundPercent: 5, scribePercent: 1 });
      const candidateId = `C${String(no).padStart(7, "0")}`;
      const payload = {
        candidateId, name: a.name, dob: a.dob, phone: a.phone, whatsappOptIn: a.whatsappOptIn, districtPrefs: a.districtPrefs,
        needs: a.needs, appliedAt: appliedAtOf(no), photo: { version: 1, objectKey: `${candidateId}/v1.png`, sha256: "a".repeat(64) }, postPrefs: a.postPrefs,
      };
      const envelope = { id: randomUUID(), type: "application.confirmed", version: 1, occurredAt: "2026-12-06T10:00:00+05:30", producer: "registration", traceId: randomUUID(), subject: candidateId, payload };
      ch.publish("ph.events", "application.confirmed.v1", Buffer.from(JSON.stringify(envelope)), { persistent: true, contentType: "application/json", messageId: envelope.id });
      sent.push({ candidateId, needGround: a.needs.groundFloor, needScribe: a.needs.scribe });
      if (i % 2000 === 1999) await ch.waitForConfirms();
    }
    await ch.waitForConfirms();
  } finally {
    await conn.close();
  }
  return sent;
}

export interface CentreBody {
  centreId: string;
  name: string;
  address: string;
  district: string;
  shifts: Record<"S1" | "S2" | "S3", { general: number; ground: number; scribe: number }>;
}

/** One centre per district with the same capacity in every shift. */
export function centresPerDistrict(cap: { general: number; ground: number; scribe: number }): CentreBody[] {
  return DEFAULT_DISTRICTS.map((district, i) => ({
    centreId: `CEN-${String(i + 1).padStart(2, "0")}`,
    name: `Centre ${i + 1}`,
    address: `${i + 1} College Road`,
    district,
    shifts: { S1: { ...cap }, S2: { ...cap }, S3: { ...cap } },
  }));
}

export async function reset(): Promise<void> {
  const r = await call("POST", "/control/reset");
  if (r.status !== 200) throw new Error(`reset answered ${r.status}`);
}

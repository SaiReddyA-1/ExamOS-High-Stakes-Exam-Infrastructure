import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import amqplib from "amqplib";
import { sql } from "drizzle-orm";
import { encodeSnapshotLine, SNAPSHOT_BUCKET, type SnapshotEntry } from "@ph/contracts";
import { clock, createDb, initPlatform, loadConfig, signToken, storage, type Config } from "@ph/platform";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STACK = `${ROOT}tools/scripts/stack.mjs`;
const SLOT = process.env["SLOT"] ?? "2";

export interface Ctx {
  config: Config;
  db: ReturnType<typeof createDb>["db"];
  pool: ReturnType<typeof createDb>["pool"];
  api: string;
  sms: string;
  whatsapp: string;
  token: string;
}

export function setup(): Ctx {
  const config = loadConfig();
  initPlatform(config);
  if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
  const { pool, db } = createDb(config.DATABASE_URL);
  const api = process.env["NOTIFICATIONS_URL"] ?? "";
  const sms = process.env["SIM_SMS_URL"] ?? "";
  const whatsapp = process.env["SIM_WHATSAPP_URL"] ?? "";
  if (api === "" || sms === "" || whatsapp === "") throw new Error("NOTIFICATIONS_URL, SIM_SMS_URL and SIM_WHATSAPP_URL are required (run through stack.mjs exec)");
  return { config, db, pool, api, sms, whatsapp, token: signToken({ sub: "test-controller", role: "controller" }) };
}

export async function http<T = unknown>(base: string, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text === "" ? null : JSON.parse(text)) as T };
}

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false>, timeoutMs = 60_000, everyMs = 250): Promise<T> {
  const until = performance.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== undefined && value !== false) return value;
    if (performance.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

export const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const candidateId = (n: number): string => `C${String(n).padStart(7, "0")}`;

// ---- processes, started and killed through the stack script (the same commands a person types) ----

export type Proc =
  | { kind: "api" }
  | { kind: "worker"; instance: number; channel: "sms" | "whatsapp" }
  | { kind: "sim"; name: "sms" | "whatsapp" };

function stackArgs(p: Proc, verb: "run" | "kill"): string[] {
  if (p.kind === "api") return [verb, "notifications", "api"];
  if (p.kind === "worker") return ["--instance", String(p.instance), verb, "notifications", "worker"];
  return [verb, "simulators", p.name];
}

export function startProc(p: Proc, extraEnv: Record<string, string> = {}): void {
  const channelEnv = p.kind === "worker" ? { CHANNEL: p.channel } : {};
  const child = spawn(process.execPath, [STACK, "--slot", SLOT, ...stackArgs(p, "run")], {
    cwd: ROOT,
    env: { ...process.env, ...channelEnv, ...extraEnv },
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
}

export function killProc(p: Proc): void {
  spawnSync(process.execPath, [STACK, "--slot", SLOT, ...stackArgs(p, "kill")], { cwd: ROOT, stdio: "ignore" });
}

export async function isUp(base: string): Promise<boolean> {
  try {
    return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

export async function ensureUp(base: string, p: Proc, extraEnv: Record<string, string> = {}): Promise<boolean> {
  if (await isUp(base)) return false;
  startProc(p, extraEnv);
  await waitFor(`${base} to answer`, async () => ((await isUp(base)) ? true : undefined), 150_000, 500);
  return true;
}

// ---- broker and storage: fabricate what the other services would send ----

export interface Publisher {
  event(type: string, subject: string, payload: unknown): Promise<void>;
  close(): Promise<void>;
}

export async function openPublisher(ctx: Ctx): Promise<Publisher> {
  const conn = await amqplib.connect(ctx.config.RABBITMQ_URL);
  const ch = await conn.createConfirmChannel();
  return {
    event: (type, subject, payload) => {
      const env = { id: randomUUID(), type, version: 1, occurredAt: "2026-01-01T00:00:00Z", producer: "test", traceId: randomUUID(), subject, payload };
      return new Promise((resolve, reject) => {
        ch.publish("ph.events", `${type}.v1`, Buffer.from(JSON.stringify(env)), { persistent: true, contentType: "application/json", messageId: env.id, type, headers: { "x-trace-id": env.traceId } }, (err) => (err ? reject(err) : resolve()));
      });
    },
    close: async () => {
      await ch.close();
      await conn.close();
    },
  };
}

export function confirmedPayload(id: string, optIn: boolean): unknown {
  return {
    candidateId: id, name: `Test Person ${id}`, dob: "2000-01-01", phone: `90000${id.slice(-5)}`, whatsappOptIn: optIn,
    districtPrefs: ["D1", "D2", "D3"], needs: { groundFloor: false, scribe: false }, appliedAt: "2026-01-01T00:00:00Z",
    photo: { version: 1, objectKey: "test/photo.png", sha256: "a".repeat(64) }, postPrefs: [],
  };
}

export async function fabricateContacts(pub: Publisher, ids: string[], optIn: (i: number) => boolean): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    await Promise.all(ids.slice(i, i + 200).map((id, j) => pub.event("application.confirmed", id, confirmedPayload(id, optIn(i + j)))));
  }
}

function entryFor(id: string, selected: boolean, changed: boolean): SnapshotEntry {
  return {
    candidateId: id, shiftId: "S1", sheetId: `sheet-${id}`, imageSha256: "b".repeat(64), keyVersion: 1, normalisationVersion: 1,
    raw: "72.25", normalised: "70.50", correct: 80, wrong: 10, blank: 60, dropped: 0, rank: selected ? 10 : 5000,
    selectedPost: selected ? "POST1" : null, departmentId: selected ? "D1" : null, changed, explanation: null,
  };
}

/** Writes a snapshot of these candidates and announces it as an approved revision. */
export async function publishRevision(
  pub: Publisher, ids: string[], opts: { revisionNo: number; kind: "final" | "correction"; publishAt: string; selected?: (i: number) => boolean; changed?: (i: number) => boolean },
): Promise<void> {
  const text = ids.map((id, i) => encodeSnapshotLine(entryFor(id, opts.selected?.(i) ?? false, opts.changed?.(i) ?? true))).join("\n") + "\n";
  const key = `revisions/${opts.revisionNo}.ndjson`;
  await storage.ensureBucket(SNAPSHOT_BUCKET);
  await storage.put(SNAPSHOT_BUCKET, key, Buffer.from(text), "application/x-ndjson");
  await pub.event("result.revision.approved", `revision:${opts.revisionNo}`, {
    revisionNo: opts.revisionNo, kind: opts.kind, reason: "test revision", publishAt: opts.publishAt,
    snapshot: { objectKey: key, sha256: createHash("sha256").update(text).digest("hex"), count: ids.length },
    keyVersions: { S1: 1, S2: 1, S3: 1 }, normalisationVersion: 1, supersedes: opts.revisionNo > 1 ? opts.revisionNo - 1 : null, changedCount: ids.length,
  });
}

export async function countOf(ctx: Ctx, query: ReturnType<typeof sql>): Promise<number> {
  const { rows } = await ctx.db.execute<{ n: number }>(query);
  return Number(rows[0]?.n ?? 0);
}

export interface LedgerItem { seq: number; candidateId: string; notificationId: string; channel: "sms" | "whatsapp"; status: "delivered" | "dropped"; second: number; clientRef: string }

export async function ledgerOf(ctx: Ctx, base: string): Promise<LedgerItem[]> {
  const { body } = await http<{ items: LedgerItem[] }>(base, ctx.token, "GET", "/control/ledger");
  return body.items;
}

export interface VendorStats { accepted: number; rejected: number; maxAcceptedPerSecond: number; maxCallsPerSecond: number; billedUnits: number }
export async function statsOf(ctx: Ctx, base: string): Promise<VendorStats> {
  return (await http<VendorStats>(base, ctx.token, "GET", "/control/stats")).body;
}

/** Clean state for one scenario: tables, queues, clock, faults, both vendors. */
export async function resetAll(ctx: Ctx, seed = 42): Promise<void> {
  await http(ctx.api, ctx.token, "PUT", "/control/faults", {});
  await http(ctx.api, ctx.token, "POST", "/control/reset");
  for (const base of [ctx.sms, ctx.whatsapp]) {
    await http(base, ctx.token, "PUT", "/control/faults", {});
    await http(base, ctx.token, "POST", "/control/reset", { seed });
  }
}

export const advanceClock = (ctx: Ctx, ms: number): Promise<unknown> => http(ctx.api, ctx.token, "POST", "/control/clock", { advanceMs: ms });
export const clockNow = async (ctx: Ctx): Promise<string> => (await http<{ now: string }>(ctx.api, ctx.token, "POST", "/control/clock", { advanceMs: 0 })).body.now;

/** An ISO time `ms` after `base` (an ISO time from clockNow), built without reading the system clock. */
export function isoAfter(base: string, ms: number): string {
  const d = clock.now();
  d.setTime(Date.parse(base) + ms);
  return d.toISOString();
}

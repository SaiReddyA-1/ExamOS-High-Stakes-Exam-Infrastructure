import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import amqplib from "amqplib";
import { sql } from "drizzle-orm";
import { createDb, initPlatform, loadConfig, signToken, storage, type Config } from "@ph/platform";
import { TINY_PNG } from "./helpers.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STACK = `${ROOT}tools/scripts/stack.mjs`;
const SLOT = process.env.SLOT ?? "3";

export const PHOTO_KEY = "test/photo.png";
const SHA = "a".repeat(64);

export interface Ctx {
  config: Config;
  db: ReturnType<typeof createDb>["db"];
  pool: ReturnType<typeof createDb>["pool"];
  base: string;
  token: string;
}

export function setup(): Ctx {
  const config = loadConfig();
  initPlatform(config);
  if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
  const { pool, db } = createDb(config.DATABASE_URL);
  const base = process.env.ADMITCARD_URL ?? "";
  if (base === "") throw new Error("ADMITCARD_URL is required (run through stack.mjs exec)");
  return { config, db, pool, base, token: signToken({ sub: "test-controller", role: "controller" }) };
}

export async function http<T = unknown>(ctx: Ctx, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${ctx.base}${path}`, {
    method,
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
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

export const candidateId = (n: number): string => `C${String(n).padStart(7, "0")}`;

// ---- processes, started and killed through the stack script (the same commands a person types) ----

export function startProc(entry: "api" | "worker", instance: number, extraEnv: Record<string, string> = {}): void {
  const child = spawn(process.execPath, [STACK, "--slot", SLOT, "--instance", String(instance), "run", "admitcard", entry], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
}

export function killProc(entry: "api" | "worker", instance: number): void {
  spawnSync(process.execPath, [STACK, "--slot", SLOT, "--instance", String(instance), "kill", "admitcard", entry], { cwd: ROOT, stdio: "ignore" });
}

export async function apiIsUp(ctx: Ctx): Promise<boolean> {
  try {
    return (await fetch(`${ctx.base}/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

// ---- broker: fabricate events and jobs as the other services would send them ----

export interface Publisher {
  event(type: string, subject: string, payload: unknown): Promise<void>;
  job(payload: { candidateId: string; cardVersion: number }, priority?: number): Promise<void>;
  close(): Promise<void>;
}

export async function openPublisher(ctx: Ctx): Promise<Publisher> {
  const conn = await amqplib.connect(ctx.config.RABBITMQ_URL);
  const ch = await conn.createConfirmChannel();
  const send = (exchange: string, key: string, type: string, version: number, subject: string, payload: unknown, priority?: number): Promise<void> => {
    const env = { id: randomUUID(), type, version, occurredAt: "2026-01-01T00:00:00Z", producer: "test", traceId: randomUUID(), subject, payload };
    return new Promise((resolve, reject) => {
      ch.publish(exchange, key, Buffer.from(JSON.stringify(env)), { persistent: true, contentType: "application/json", messageId: env.id, type, ...(priority === undefined ? {} : { priority }), headers: { "x-trace-id": env.traceId } }, (err) => (err ? reject(err) : resolve()));
    });
  };
  return {
    event: (type, subject, payload) => send("ph.events", `${type}.v1`, type, 1, subject, payload),
    job: (payload, priority = 1) => send("ph.jobs", "admitcard.generate", "job.admitcard.generate", 1, payload.candidateId, payload, priority),
    close: async () => {
      await ch.close();
      await conn.close();
    },
  };
}

export async function putPhoto(): Promise<void> {
  await storage.ensureBucket("photos");
  await storage.put("photos", PHOTO_KEY, TINY_PNG, "image/png");
}

export async function fabricate(pub: Publisher, ids: string[], seatBase = 1): Promise<void> {
  await Promise.all(ids.map(async (id, i) => {
    await pub.event("application.confirmed", id, {
      candidateId: id, name: `Test Person ${id}`, dob: "2000-01-01", phone: "9000000000", whatsappOptIn: false,
      districtPrefs: ["D1", "D2", "D3"], needs: { groundFloor: false, scribe: false }, appliedAt: "2026-01-01T00:00:00Z",
      photo: { version: 1, objectKey: PHOTO_KEY, sha256: SHA }, postPrefs: [],
    });
    await pub.event("seat.assigned", id, {
      candidateId: id, assignmentVersion: 1, centre: { id: "CEN1", name: "Centre One", address: "1 Main Road", district: "D1" },
      shift: { id: "S1", date: "2026-03-01", reportingTime: "08:00" }, seatNo: seatBase + i, seatType: "general",
      reason: "initial", runId: "fabricated", previous: null,
    });
  }));
}

export async function countOf(ctx: Ctx, query: ReturnType<typeof sql>): Promise<number> {
  const { rows } = await ctx.db.execute<{ n: number }>(query);
  return Number(rows[0]?.n ?? 0);
}

export async function waitForProjections(ctx: Ctx, ids: string[]): Promise<void> {
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `);
  await waitFor(`${ids.length} projections`, async () => {
    const c = await countOf(ctx, sql`select count(*)::int as n from candidates where candidate_id in (${list})`);
    const s = await countOf(ctx, sql`select count(*)::int as n from seats where candidate_id in (${list})`);
    return c === ids.length && s === ids.length ? true : undefined;
  }, 120_000);
}

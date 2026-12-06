import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import amqplib from "amqplib";
import { clock, createDb, initPlatform, loadConfig, signToken, type Config } from "@ph/platform";
import { syntheticDob } from "../src/domain/synthetic.js";
import { SNAPSHOT_BUCKET, encodeSnapshotLine, snapshotKey, type SnapshotEntry } from "@ph/contracts";
import { storage } from "@ph/platform";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STACK = `${ROOT}tools/scripts/stack.mjs`;
const SLOT = process.env.SLOT ?? "1";

export interface Ctx {
  config: Config;
  db: ReturnType<typeof createDb>["db"];
  pool: ReturnType<typeof createDb>["pool"];
  base: string;
  controller: string;
}

export function setup(): Ctx {
  const config = loadConfig();
  initPlatform(config);
  if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
  const { pool, db } = createDb(config.DATABASE_URL);
  const base = process.env.LOOKUP_URL ?? "";
  if (base === "") throw new Error("LOOKUP_URL is required (run through stack.mjs exec --service lookup)");
  return { config, db, pool, base, controller: signToken({ sub: "test-controller", role: "controller" }) };
}

export const tokenFor = (candidateId: string): string => signToken({ sub: candidateId, role: "candidate" });

export async function http<T = unknown>(
  ctx: Ctx, method: string, path: string, opts: { body?: unknown; token?: string | null } = {},
): Promise<{ status: number; body: T; headers: Headers }> {
  const token = opts.token === undefined ? ctx.controller : opts.token;
  const res = await fetch(`${ctx.base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    // binary or plain text
  }
  return { status: res.status, body: body as T, headers: res.headers };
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

/** Runs `fn` over `items` with at most `width` calls in flight. */
export async function inChunks<T, R>(items: T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T);
    }
  }));
  return out;
}

export const candidateId = (n: number): string => `C${String(n).padStart(7, "0")}`;
export const dobOf = (n: number): string => syntheticDob(n);

/** An ISO time `ms` after `baseIso`. */
export function isoPlus(baseIso: string, ms: number): string {
  const d = new Date(0);
  d.setTime(Date.parse(baseIso) + ms);
  return d.toISOString();
}

// ---- processes, started through the stack script (the same commands a person types) ----

export function startProc(entry: "api" | "projector"): void {
  const child = spawn(process.execPath, [STACK, "--slot", SLOT, "run", "lookup", entry], {
    cwd: ROOT, env: { ...process.env }, stdio: "ignore", detached: true, windowsHide: true,
  });
  child.unref();
}

export function killProc(entry: "api" | "projector"): void {
  spawnSync(process.execPath, [STACK, "--slot", SLOT, "kill", "lookup", entry], { cwd: ROOT, stdio: "ignore" });
}

export async function apiIsUp(ctx: Ctx): Promise<boolean> {
  try {
    return (await fetch(`${ctx.base}/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

// ---- broker: facts as the other services would send them ----

export interface Publisher {
  event(type: string, subject: string, payload: unknown, version?: number, id?: string): Promise<void>;
  close(): Promise<void>;
}

export async function openPublisher(ctx: Ctx): Promise<Publisher> {
  const conn = await amqplib.connect(ctx.config.RABBITMQ_URL);
  const ch = await conn.createConfirmChannel();
  return {
    event: (type, subject, payload, version = 1, id = randomUUID()) => {
      const env = { id, type, version, occurredAt: clock.iso(), producer: "test", traceId: randomUUID(), subject, payload };
      return new Promise((resolve, reject) => {
        ch.publish("ph.events", `${type}.v${version}`, Buffer.from(JSON.stringify(env)), {
          persistent: true, contentType: "application/json", messageId: env.id, type, headers: { "x-trace-id": env.traceId },
        }, (err) => (err ? reject(err) : resolve()));
      });
    },
    close: async () => {
      await ch.close();
      await conn.close();
    },
  };
}

export function confirmed(n: number): Record<string, unknown> {
  const id = candidateId(n);
  return {
    candidateId: id, name: `Test Person ${n}`, dob: dobOf(n), phone: "9000000000", whatsappOptIn: false,
    districtPrefs: ["D1", "D2", "D3"], needs: { groundFloor: false, scribe: false }, appliedAt: clock.iso(),
    photo: { version: 1, objectKey: "photos/x.png", sha256: "a".repeat(64) }, postPrefs: [],
  };
}

export function snapshotEntry(n: number, extra: Partial<SnapshotEntry> = {}): SnapshotEntry {
  return {
    candidateId: candidateId(n), shiftId: "S1", sheetId: `SH${n}`, imageSha256: "b".repeat(64), keyVersion: 1, normalisationVersion: 1,
    raw: "100.00", normalised: "101.00", correct: 40, wrong: 0, blank: 110, dropped: 0, rank: n, selectedPost: null,
    departmentId: null, changed: false, explanation: null, ...extra,
  };
}

/** Writes a snapshot object like scoring does and returns the fields of the announcement. */
export async function putSnapshot(revisionNo: number, entries: SnapshotEntry[]): Promise<{ objectKey: string; sha256: string; count: number }> {
  const body = `${entries.map((e) => encodeSnapshotLine(e)).join("\n")}\n`;
  await storage.ensureBucket(SNAPSHOT_BUCKET);
  const objectKey = snapshotKey(revisionNo);
  await storage.put(SNAPSHOT_BUCKET, objectKey, Buffer.from(body), "application/x-ndjson");
  return { objectKey, sha256: createHash("sha256").update(body).digest("hex"), count: entries.length };
}

export const qrToken = (seed: string): string => createHash("sha256").update(seed).digest("base64url").slice(0, 22);

export async function advanceClock(ctx: Ctx, ms: number): Promise<string> {
  const r = await http<{ now: string }>(ctx, "POST", "/control/clock", { body: { advanceMs: ms } });
  // Every process polls the shared offset every 250 ms.
  await new Promise((resolve) => setTimeout(resolve, 600));
  return r.body.now;
}

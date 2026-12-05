import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import amqplib, { type ConfirmChannel, type ChannelModel } from "amqplib";
import pg from "pg";
import { z } from "zod";
import { EVENTS_EXCHANGE, JOBS_EXCHANGE, jobTypeFor, routingKeyFor, type ShiftId } from "@ph/contracts";
import { clock, initPlatform, loadConfig, signToken, type Role } from "@ph/platform";

// Integration tests run through `stack.mjs --slot 5 exec --service scoring`, which sets these.
const env = z.object({ SCORING_URL: z.string().url(), DATABASE_URL: z.string().min(1), RABBITMQ_URL: z.string().min(1) }).parse(process.env);
export const BASE = env.SCORING_URL;
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

let ready = false;
export function initTestPlatform(): void {
  if (ready) return;
  initPlatform({ ...loadConfig(), LOG_LEVEL: "warn" });
  ready = true;
}

// 60 days: a test file may start while another file's business clock offset is still being picked up.
export const token = (role: Role, sub = "tester"): string => signToken({ sub, role }, 60 * 24 * 3600);

export async function api<T = unknown>(method: string, path: string, body?: unknown, role: Role | null = "controller", sub?: string): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (role) headers.authorization = `Bearer ${token(role, sub)}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false | null>, timeoutMs = 300_000, stepMs = 500): Promise<T> {
  const deadline = clock.realNow() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (clock.realNow() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

export function createPool(): pg.Pool {
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  pool.on("error", () => undefined);
  return pool;
}

/** Publishes fabricated events and jobs straight to the slot's broker, the way another service's relay would. */
export async function connectBroker(): Promise<{ publishEvent: (type: string, subject: string, payload: unknown) => Promise<void>; publishJob: (payload: unknown) => Promise<void>; close: () => Promise<void> }> {
  const conn: ChannelModel = await amqplib.connect(env.RABBITMQ_URL);
  const ch: ConfirmChannel = await conn.createConfirmChannel();
  const send = (exchange: string, routingKey: string, envelope: unknown): Promise<void> =>
    new Promise((resolve, reject) => {
      ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(envelope)), { persistent: true, contentType: "application/json" }, (err) => (err ? reject(err) : resolve()));
    });
  const envelope = (type: string, subject: string, payload: unknown) => ({
    id: randomUUID(), type, version: 1, occurredAt: clock.iso(), producer: "test", traceId: randomUUID(), subject, payload,
  });
  return {
    publishEvent: (type, subject, payload) => send(EVENTS_EXCHANGE, routingKeyFor(type, 1), envelope(type, subject, payload)),
    publishJob: (payload) => send(JOBS_EXCHANGE, "scoring.jobs", envelope(jobTypeFor("scoring.jobs"), "scoring.jobs", payload)),
    close: async () => {
      await ch.close();
      await conn.close();
    },
  };
}

export const candidateId = (n: number): string => `C${String(n).padStart(7, "0")}`;
export const shiftOf = (n: number, perShift: number): ShiftId => (["S1", "S2", "S3"] as const)[Math.floor((n - 1) / perShift)] ?? "S3";

/** Date of birth from the candidate number; many share one, so the rank tie-breaks get exercised. */
export const dobOf = (n: number): string => `19${90 + (n % 10)}-0${1 + (n % 9)}-1${n % 10}`;

export function applicationConfirmed(n: number) {
  const id = candidateId(n);
  return {
    candidateId: id, name: "Test Candidate", dob: dobOf(n), phone: `90000${String(n % 100000).padStart(5, "0")}`, whatsappOptIn: false,
    districtPrefs: ["District 01", "District 02", "District 03"], needs: { groundFloor: false, scribe: false },
    appliedAt: clock.iso(), photo: { version: 1, objectKey: `photos/${id}/1`, sha256: "0".repeat(64) }, postPrefs: ["P01"],
  };
}

/** A scoring worker child process (tsx) with the slot environment plus overrides. */
export function spawnWorker(overrides: Record<string, string>): ChildProcess {
  const tsxCli = join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const childEnv: NodeJS.ProcessEnv = { ...process.env, LOG_LEVEL: "warn", ...overrides };
  delete childEnv.PORT;
  return spawn(process.execPath, [tsxCli, join(REPO_ROOT, "services", "scoring", "src", "worker.ts")], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ["ignore", "inherit", "inherit"],
  });
}

export async function resetScoring(): Promise<void> {
  const res = await api("POST", "/control/reset", {});
  if (res.status !== 200) throw new Error(`reset failed: ${res.status}`);
  await api("PUT", "/control/faults", {});
}

/** Consumers on scoring.jobs right now, from the management API (stats refresh every few seconds). */
export async function jobConsumers(): Promise<number> {
  const config = loadConfig();
  const res = await fetch(`${config.MGMT_BASE_URL}/api/queues/${encodeURIComponent(config.RABBITMQ_VHOST)}/scoring.jobs`, {
    headers: { authorization: config.MGMT_AUTH },
  });
  if (!res.ok) return -1;
  return ((await res.json()) as { consumers?: number }).consumers ?? 0;
}

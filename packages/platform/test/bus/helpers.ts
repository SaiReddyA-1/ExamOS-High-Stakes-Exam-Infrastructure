import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import amqplib, { type Channel, type ChannelModel } from "amqplib";
import { Redis } from "ioredis";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import pino from "pino";
import { z } from "zod";
import type { BusDeps } from "../../src/bus/deps.js";
import { createRedisInflight } from "../../src/bus/inflight.js";

// Tests cannot use loadConfig (P0-B2 owns it); the same zod-at-the-edge rule applies here.
const testEnv = z
  .object({
    DATABASE_URL: z.string().min(1),
    RABBITMQ_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    LOG_LEVEL: z.string().default("warn"),
  })
  .parse(process.env);

export const DATABASE_URL = testEnv.DATABASE_URL;
export const RABBITMQ_URL = testEnv.RABBITMQ_URL;
export const REDIS_URL = testEnv.REDIS_URL;
export const PLATFORM_DIR = fileURLToPath(new URL("../..", import.meta.url));
const CHILD_ENTRY = fileURLToPath(new URL("./fixtures/child.ts", import.meta.url));

// A fixed business time: occurredAt is only a stamp in these tests.
export const FIXED_NOW = (): Date => new Date("2026-12-20T10:00:00+05:30");
export const realNow = (): number => performance.timeOrigin + performance.now();

const traceStore = new AsyncLocalStorage<string>();

export interface TestDepsOptions {
  schema: string;
  serviceName: string;
  amqpUrl?: string;
  retryTestTier?: boolean;
  crashPoint?: (name: string) => Promise<void>;
  logger?: pino.Logger;
  eventsPrefetch?: number;
  /** In-flight marks in the slot's Redis, as a service gets them from buildBusDeps. */
  inflight?: boolean;
}

let inflightRedis: Redis | undefined;

/** Closes the Redis client the in-flight marks use, if one was opened. */
export function closeInflightRedis(): void {
  inflightRedis?.disconnect();
  inflightRedis = undefined;
}

/** A logger that keeps every line it writes, for asserting on the per-message log lines. */
export function capturingLogger(level = "info"): { logger: pino.Logger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger = pino({ level, base: undefined }, { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) });
  return { logger, lines };
}

/** Each test file gets its own PostgreSQL schema (through search_path), so relays of different files never share an outbox. */
export function createTestDeps(opts: TestDepsOptions): BusDeps {
  const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 5, options: `-c search_path=${opts.schema}` });
  pool.on("error", () => undefined);
  const deps: BusDeps = {
    serviceName: opts.serviceName,
    amqpUrl: opts.amqpUrl ?? RABBITMQ_URL,
    pool,
    db: drizzle(pool),
    logger: opts.logger ?? pino({ level: testEnv.LOG_LEVEL, base: { service: opts.serviceName } }),
    now: FIXED_NOW,
    realNow,
    currentTraceId: () => traceStore.getStore() ?? "trace-test",
    withTrace: (traceId, fn) => traceStore.run(traceId, fn),
  };
  if (opts.retryTestTier !== undefined) deps.retryTestTier = opts.retryTestTier;
  if (opts.crashPoint) deps.crashPoint = opts.crashPoint;
  if (opts.eventsPrefetch !== undefined) deps.eventsPrefetch = opts.eventsPrefetch;
  if (opts.inflight) {
    inflightRedis ??= new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
    inflightRedis.on("error", () => undefined);
    const client = inflightRedis;
    deps.inflight = createRedisInflight(() => client);
  }
  return deps;
}

/** The same tables a service gets from its Drizzle schema, plus two tables the tests use to observe effects. */
export async function resetSchema(schema: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query(`drop schema if exists ${schema} cascade`);
    await client.query(`create schema ${schema}`);
    await client.query(`set search_path = ${schema}`);
    await client.query(`
      create table outbox (
        outbox_id uuid primary key,
        seq bigserial not null,
        event_id uuid not null,
        kind text not null constraint ck_outbox_kind check (kind in ('event', 'job')),
        exchange text not null,
        routing_key text not null,
        priority integer,
        envelope jsonb not null,
        trace_id text not null,
        published_at timestamptz,
        created_at timestamptz not null default now()
      );
      create index ix_outbox_relay_order on outbox ((coalesce(priority, 5)) desc, seq) where published_at is null;
      create index ix_outbox_trace_id on outbox (trace_id);
      create table inbox (
        consumer text not null,
        event_id uuid not null,
        type text not null,
        trace_id text not null,
        received_at timestamptz not null default now(),
        created_at timestamptz not null default now(),
        constraint pk_inbox primary key (consumer, event_id)
      );
      create table b1_effects (event_id uuid not null, note text, pid integer);
      create table b1_results (event_id uuid not null, result text not null, pid integer);
    `);
  } finally {
    await client.end();
  }
}

export async function dropSchema(schema: string): Promise<void> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query(`drop schema if exists ${schema} cascade`);
  } finally {
    await client.end();
  }
}

export async function countRows(pool: pg.Pool, query: string, params: unknown[] = []): Promise<number> {
  const res = await pool.query<{ n: string }>(query, params);
  return Number(res.rows[0]?.n ?? 0);
}

/** Polls until `check` returns true. Real time, short sleeps. */
export async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs: number, everyMs = 100): Promise<void> {
  const deadline = realNow() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (realNow() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for: ${what}`);
    await sleep(everyMs);
  }
}

/** A plain amqplib connection for looking at queues from the outside. Each call gets a fresh channel. */
export interface BrokerAdmin {
  queue(name: string): Promise<{ messageCount: number; consumerCount: number } | null>;
  purge(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  getAll(name: string): Promise<amqplib.GetMessage[]>;
  publishRaw(queue: string, body: Buffer): Promise<void>;
  close(): Promise<void>;
}

async function withChannel<T>(conn: ChannelModel, fn: (ch: Channel) => Promise<T>): Promise<T | null> {
  const ch = await conn.createChannel();
  ch.on("error", () => undefined);
  try {
    return await fn(ch);
  } catch {
    return null;
  } finally {
    await ch.close().catch(() => undefined);
  }
}

export async function openAdmin(url = RABBITMQ_URL): Promise<BrokerAdmin> {
  const conn = await amqplib.connect(url);
  conn.on("error", () => undefined);
  return {
    queue: (name) => withChannel(conn, async (ch) => ch.checkQueue(name)),
    purge: async (name) => {
      await withChannel(conn, (ch) => ch.purgeQueue(name));
    },
    remove: async (name) => {
      await withChannel(conn, (ch) => ch.deleteQueue(name));
    },
    getAll: async (name) =>
      (await withChannel(conn, async (ch) => {
        const out: amqplib.GetMessage[] = [];
        for (let m = await ch.get(name, { noAck: true }); m; m = await ch.get(name, { noAck: true })) out.push(m);
        return out;
      })) ?? [],
    publishRaw: async (queue, body) => {
      await withChannel(conn, async (ch) => {
        ch.sendToQueue(queue, body, { persistent: true });
      });
    },
    close: async () => {
      await conn.close().catch(() => undefined);
    },
  };
}

export interface Child {
  proc: ChildProcess;
  output: string[];
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** Runs test/bus/fixtures/child.ts in its own process (relay or consumer) with the slot environment. */
export function spawnChild(env: Record<string, string>): Child {
  const proc = spawn(process.execPath, ["--import", "tsx", CHILD_ENTRY], {
    cwd: PLATFORM_DIR,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output: string[] = [];
  proc.stdout?.on("data", (d: Buffer) => output.push(d.toString()));
  proc.stderr?.on("data", (d: Buffer) => output.push(d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.on("exit", (code, signal) => resolve({ code, signal }));
  });
  return { proc, output, exited };
}

/**
 * Polls `check` while `child` runs. Returns "done" when the check passes, or the child's exit (signal or
 * "code N") when it exits first; polling stops either way, so nothing keeps running into the next round
 * and rejects there. Throws with the end of the child's output when neither happens in time.
 */
export async function waitWhileChildRuns(child: Child, what: string, check: () => Promise<boolean>, timeoutMs: number, everyMs = 100): Promise<string> {
  let exit: string | undefined;
  void child.exited.then((e) => {
    exit = e.signal ?? `code ${String(e.code)}`;
  });
  const deadline = realNow() + timeoutMs;
  for (;;) {
    if (exit !== undefined) return exit;
    if (await check()) return "done";
    if (exit !== undefined) return exit;
    if (realNow() > deadline) {
      throw new Error(`timed out after ${timeoutMs} ms waiting for: ${what}\nchild output:\n${child.output.join("").slice(-3000)}`);
    }
    await Promise.race([sleep(everyMs), child.exited]);
  }
}

export async function stopChild(child: Child): Promise<void> {
  if (child.proc.exitCode === null && child.proc.signalCode === null) {
    child.proc.kill("SIGKILL");
    await child.exited;
  }
}

export function newId(): string {
  return randomUUID();
}

import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Express } from "express";
import { createApp, createDb, initPlatform, loadConfig, signToken, type Role } from "../../src/index.js";
import { clock, redis, stopClock } from "../../src/index.js";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export interface TestApp {
  base: string;
  close: () => Promise<void>;
  config: ReturnType<typeof loadConfig>;
  pool: ReturnType<typeof createDb>["pool"];
}

/** Boots a platform app on a random port using the slot environment. */
export async function startTestApp(options: {
  routes?: (app: Express) => void;
  queues?: string[];
  resetTables?: string[];
}): Promise<TestApp> {
  const config = loadConfig();
  initPlatform(config);
  const { pool, db } = createDb(config.DATABASE_URL ?? "");
  const app = createApp({ config, pool, db, ...options });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    config,
    pool,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
      stopClock();
      redis.disconnect();
    },
  };
}

export const tokenFor = (role: Role, sub = "tester"): string => signToken({ sub, role });

export function authHeaders(role: Role = "controller"): Record<string, string> {
  return { authorization: `Bearer ${tokenFor(role)}`, "content-type": "application/json" };
}

export async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 20_000, stepMs = 50): Promise<T> {
  const deadline = clock.realNow() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (clock.realNow() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

/** Runs a TypeScript helper in a child process with the current environment plus overrides. */
export function runChild(script: string, env: Record<string, string>): ChildProcess {
  const tsxCli = join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const scriptPath = fileURLToPath(new URL(`./children/${script}`, import.meta.url));
  return spawn(process.execPath, [tsxCli, scriptPath], {
    env: { ...process.env, LOG_LEVEL: "silent", ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** Collects JSON lines a child prints and lets a test wait for a line that satisfies a check. */
export function jsonLines(child: ChildProcess): { lines: Record<string, unknown>[] } {
  const out = { lines: [] as Record<string, unknown>[] };
  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const p of parts) {
      try {
        out.lines.push(JSON.parse(p) as Record<string, unknown>);
      } catch {
        // not a JSON line
      }
    }
  });
  return out;
}

export async function postJson(url: string, body: unknown, headers = authHeaders()): Promise<Response> {
  return fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
}

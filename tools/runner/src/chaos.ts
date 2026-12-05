// Kill, stop, start and restart single components for fault scenarios.
// Full stack: Docker Engine API over plain http with socketPath (/var/run/docker.sock in
// the runner container, //./pipe/docker_engine on the Windows host). Containers are found
// by their compose labels, so "kill one copy" kills exactly one container.
// Slot (host processes): `stack.mjs --slot <n> kill|run`. Shared infrastructure on a slot
// is never touched. If neither works: print the manual command and wait for Enter.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { Log } from "./log.js";

export type ChaosMode = "docker" | "slot" | "manual";
export interface Target { name: string; id: string; state: string; number: number }

export interface Chaos {
  mode: ChaosMode;
  list(service: string): Promise<Target[]>;
  killOne(service: string, which?: number): Promise<string>;
  stop(service: string): Promise<string[]>;
  start(service: string): Promise<string[]>;
  restart(service: string): Promise<string[]>;
}

export class ChaosError extends Error {
  override name = "ChaosError";
}

export const INFRA_SERVICES = new Set(["postgres", "redis", "rabbitmq", "seaweedfs"]);

// ---------- Docker Engine API ----------

function dockerRequest(socketPath: string, method: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((res, rej) => {
    const req = http.request({ socketPath, path, method, timeout: 30000 }, (r) => {
      let body = "";
      r.setEncoding("utf8");
      r.on("data", (d: string) => { body += d; });
      r.on("end", () => res({ status: r.statusCode ?? 0, body }));
    });
    req.on("timeout", () => req.destroy(new Error("docker api timeout")));
    req.on("error", rej);
    req.end();
  });
}

export async function dockerAvailable(socketPath: string): Promise<boolean> {
  try {
    return (await dockerRequest(socketPath, "GET", "/_ping")).status === 200;
  } catch {
    return false;
  }
}

interface DockerContainer { Id: string; Names: string[]; State: string; Labels: Record<string, string> }

export function createDockerChaos(socketPath: string, project: string, log: Log): Chaos {
  async function list(service: string): Promise<Target[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${project}`, `com.docker.compose.service=${service}`] }));
    const r = await dockerRequest(socketPath, "GET", `/containers/json?all=1&filters=${filters}`);
    if (r.status !== 200) throw new ChaosError(`docker list ${service}: ${r.status} ${r.body}`);
    return (JSON.parse(r.body) as DockerContainer[])
      .map((c) => ({ id: c.Id, name: (c.Names[0] ?? c.Id).replace(/^\//, ""), state: c.State, number: Number(c.Labels["com.docker.compose.container-number"] ?? 0) }))
      .sort((a, b) => a.number - b.number);
  }
  async function act(t: Target, action: string): Promise<string> {
    const r = await dockerRequest(socketPath, "POST", `/containers/${t.id}/${action}`);
    // 204 done, 304 already in that state
    if (r.status !== 204 && r.status !== 304) throw new ChaosError(`docker ${action} ${t.name}: ${r.status} ${r.body}`);
    log(`docker ${action.split("?")[0]}`, { container: t.name });
    return t.name;
  }
  async function all(service: string, action: string): Promise<string[]> {
    const targets = await list(service);
    if (targets.length === 0) throw new ChaosError(`no container for compose service ${service} in project ${project}`);
    return Promise.all(targets.map((t) => act(t, action)));
  }
  return {
    mode: "docker",
    list,
    async killOne(service, which) {
      const running = (await list(service)).filter((t) => t.state === "running");
      const target = which === undefined ? running[running.length - 1] : running.find((t) => t.number === which);
      if (!target) throw new ChaosError(`no running copy of ${service} to kill`);
      return act(target, "kill?signal=SIGKILL");
    },
    stop: (service) => all(service, "stop?t=10"),
    start: (service) => all(service, "start"),
    restart: (service) => all(service, "restart?t=10"),
  };
}

// ---------- slot: host processes through stack.mjs ----------

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const STACK = join(REPO_ROOT, "tools", "scripts", "stack.mjs");

// Compose service name to the (service, entry) pair stack.mjs runs.
export function slotProcessFor(composeService: string): { service: string; entry: string } {
  if (INFRA_SERVICES.has(composeService)) throw new ChaosError(`${composeService} is shared infrastructure on a slot; infrastructure restarts run only on the full stack`);
  if (composeService.startsWith("sim-")) return { service: "simulators", entry: composeService.slice(4) };
  const fixed: Record<string, { service: string; entry: string }> = {
    "ingest-worker": { service: "scanning", entry: "worker" },
    "lookup-projector": { service: "lookup", entry: "projector" },
    "notify-sms-worker": { service: "notifications", entry: "worker" },
    "notify-whatsapp-worker": { service: "notifications", entry: "worker" },
    "notify-webhook-worker": { service: "notifications", entry: "worker" },
  };
  if (fixed[composeService]) return fixed[composeService];
  const m = /^([a-z]+)-worker$/.exec(composeService);
  if (m) return { service: m[1] as string, entry: "worker" };
  return { service: composeService, entry: "api" };
}

// Parses `stack.mjs --slot n ps` lines: "<service>-<entry>-<k> pid=123 running".
export function parsePs(text: string, service: string, entry: string): Target[] {
  const prefix = `${service}-${entry}-`;
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^(\S+)\s+pid=(\d+)\s+(\w+)/.exec(line.trim());
    if (!m || !(m[1] as string).startsWith(prefix)) return [];
    const k = Number((m[1] as string).slice(prefix.length));
    return Number.isInteger(k) ? [{ name: m[1] as string, id: m[2] as string, state: m[3] as string, number: k }] : [];
  });
}

export function createSlotChaos(slot: number, log: Log): Chaos {
  const stack = (args: string[]) => spawnSync(process.execPath, [STACK, "--slot", String(slot), ...args], { cwd: REPO_ROOT, encoding: "utf8" });
  async function list(service: string): Promise<Target[]> {
    const p = slotProcessFor(service);
    return parsePs(stack(["ps"]).stdout ?? "", p.service, p.entry);
  }
  function kill(service: string, k: number): string {
    const p = slotProcessFor(service);
    const r = stack(["kill", p.service, p.entry, "--instance", String(k)]);
    if (r.status !== 0) throw new ChaosError(`stack kill ${p.service} ${p.entry} ${k}: ${r.stderr || r.stdout}`);
    log("slot kill", { service: p.service, entry: p.entry, instance: k });
    return `${p.service}-${p.entry}-${k}`;
  }
  function start(service: string, k: number): string {
    const p = slotProcessFor(service);
    const logDir = join(REPO_ROOT, "..", ".tmp", "runner-logs");
    mkdirSync(logDir, { recursive: true });
    const fd = openSync(join(logDir, `s${slot}-${p.service}-${p.entry}-${k}.log`), "a");
    const child = spawn(process.execPath, [STACK, "--slot", String(slot), "run", p.service, p.entry, "--instance", String(k)], {
      cwd: REPO_ROOT, detached: true, stdio: ["ignore", fd, fd], windowsHide: true,
    });
    child.unref();
    log("slot start", { service: p.service, entry: p.entry, instance: k });
    return `${p.service}-${p.entry}-${k}`;
  }
  const running = async (service: string) => (await list(service)).filter((t) => t.state === "running");
  return {
    mode: "slot",
    list,
    async killOne(service, which) {
      const r = await running(service);
      const target = which === undefined ? r[r.length - 1] : r.find((t) => t.number === which);
      if (!target) throw new ChaosError(`no running copy of ${service} on slot ${slot}`);
      return kill(service, target.number);
    },
    // Windows has no graceful stop for these processes; stop is a kill (taskkill /F /T).
    stop: async (service) => (await running(service)).map((t) => kill(service, t.number)),
    start: async (service) => {
      const known = await list(service);
      const instances = known.length > 0 ? known.map((t) => t.number) : [1];
      return instances.filter((k) => !known.some((t) => t.number === k && t.state === "running")).map((k) => start(service, k));
    },
    restart: async (service) => {
      const r = await running(service);
      const instances = r.length > 0 ? r.map((t) => t.number) : [1];
      for (const k of instances) if (r.some((t) => t.number === k)) kill(service, k);
      return instances.map((k) => start(service, k));
    },
  };
}

// ---------- manual fallback ----------

async function askToContinue(command: string): Promise<void> {
  process.stderr.write(`\n  The runner cannot reach Docker. Run this by hand, then press Enter:\n    ${command}\n`);
  if (!process.stdin.isTTY) throw new ChaosError(`no Docker access and no terminal to wait on; run by hand: ${command}`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  await rl.question("  Press Enter when done. ");
  rl.close();
}

export function createManualChaos(project: string): Chaos {
  const dc = `docker compose -p ${project}`;
  return {
    mode: "manual",
    list: async () => [],
    killOne: async (service) => { await askToContinue(`${dc} ps ${service}   then   docker kill -s KILL <one container name>`); return service; },
    stop: async (service) => { await askToContinue(`${dc} stop ${service}`); return [service]; },
    start: async (service) => { await askToContinue(`${dc} start ${service}`); return [service]; },
    restart: async (service) => { await askToContinue(`${dc} restart ${service}`); return [service]; },
  };
}

export async function createChaos(opts: { slot: number | undefined; socketPath: string; project: string; log: Log }): Promise<Chaos> {
  if (opts.slot !== undefined) return createSlotChaos(opts.slot, opts.log);
  if (await dockerAvailable(opts.socketPath)) return createDockerChaos(opts.socketPath, opts.project, opts.log);
  return createManualChaos(opts.project);
}

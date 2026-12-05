#!/usr/bin/env node
// Shared dev infrastructure and per-agent slots. Plain Node; child processes are
// always spawned with an argument array (a shell is used only for .cmd files).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, openSync, closeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { Redis } from "ioredis";
import amqplib from "amqplib";
import {
  S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand, ListBucketsCommand,
  ListObjectsV2Command, DeleteObjectsCommand, DeleteBucketCommand, DeleteObjectCommand,
} from "@aws-sdk/client-s3";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Shared scratch (build locks, slot pid files) must be the SAME folder for the
// main checkout and every worktree, or the two-build cap is not shared. Resolve
// it from git's common directory (the main repo's .git), not from this file.
function mainRepoRoot() {
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: ROOT, encoding: "utf8" });
  const common = r.status === 0 ? r.stdout.trim() : "";
  return common ? dirname(common) : ROOT;
}
const TMP = process.env.PH_TMP ?? resolve(mainRepoRoot(), "..", ".tmp");
const INFRA_FILE = join(ROOT, "infra", "docker-compose.infra.yml");

const SERVICES = {
  registration: 4001, payments: 4002, allocation: 4003, admitcard: 4004,
  scanning: 4005, scoring: 4006, lookup: 4007, notifications: 4008,
};
const SIMULATORS = { gateway: 4101, sms: 4102, whatsapp: 4103, hub: 4104, department: 4105 };
const DB_NAMES = [...Object.keys(SERVICES), "platform"];

const PG_ADMIN = "postgres://ph_dev:dev-only-postgres@localhost:25432/postgres";
const MGMT = { url: "http://localhost:25673", user: "ph", pass: "dev-only-rabbit" };

function fail(message) {
  console.error(`stack: ${message}`);
  process.exit(1);
}

// ---------- argument parsing ----------

function parseArgs(argv) {
  const opts = { slot: null, service: null, instance: 1 };
  const rest = [];
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest.push(...argv.slice(i)); break; }
    if (a === "--slot") opts.slot = Number(argv[++i]);
    else if (a === "--service") opts.service = argv[++i];
    else if (a === "--instance") opts.instance = Number(argv[++i]);
    else rest.push(a);
  }
  return { opts, rest };
}

function requireSlot(opts) {
  if (!Number.isInteger(opts.slot) || opts.slot < 1 || opts.slot > 9) fail("--slot <1..9> is required");
  return opts.slot;
}

// ---------- slot environment ----------

function slotEnv(slot, service, entry, instance = 1) {
  const env = {
    SLOT: String(slot),
    RABBITMQ_URL: `amqp://ph:dev-only-rabbit@localhost:25672/s${slot}`,
    RABBITMQ_MGMT_URL: "http://ph:dev-only-rabbit@localhost:25673",
    REDIS_URL: `redis://localhost:26379/${slot}`,
    S3_ENDPOINT: "http://localhost:28333",
    S3_REGION: "us-east-1",
    S3_FORCE_PATH_STYLE: "true",
    S3_ACCESS_KEY: "dev-only-s3-key",
    S3_SECRET_KEY: "dev-only-s3-secret",
    S3_BUCKET_PREFIX: `s${slot}-`,
    DB_POOL_MAX: "5",
    CLOCK_MODE: "controllable",
    CONTROL_API: "on",
    JWT_SECRET: "dev-only-jwt",
    LOG_LEVEL: "info",
    npm_config_cache: join(TMP, "npm-cache"),
  };
  for (const [name, base] of Object.entries(SERVICES)) env[`${name.toUpperCase()}_URL`] = `http://localhost:${slot * 1000 + base}`;
  for (const [name, base] of Object.entries(SIMULATORS)) env[`SIM_${name.toUpperCase()}_URL`] = `http://localhost:${slot * 1000 + base}`;
  if (service) {
    if (service === "simulators") {
      env.SERVICE_NAME = entry ? `sim-${entry}` : "simulators";
    } else {
      env.SERVICE_NAME = service;
      env.DATABASE_URL = `postgres://ph_dev:dev-only-postgres@localhost:25432/${service}_s${slot}`;
      // Same as compose: the projector has no HTTP to keep a pooled connection free for.
      if (entry === "projector") env.EVENTS_PREFETCH = "20";
    }
    const base = service === "simulators" ? SIMULATORS[entry] : SERVICES[service];
    // Copies after the first get no PORT (they are workers without an HTTP listener).
    if (base && instance === 1) env.PORT = String(slot * 1000 + base);
  }
  return env;
}

function printEnv(env) {
  for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`);
}

// ---------- running processes ----------

function needsShell(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function quoteForCmd(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function runChild(command, args, env, options = {}) {
  const shell = needsShell(command);
  const child = shell
    ? spawn(`${command} ${args.map(quoteForCmd).join(" ")}`, { cwd: ROOT, env, stdio: "inherit", shell: true, ...options })
    : spawn(command, args, { cwd: ROOT, env, stdio: "inherit", ...options });
  return child;
}

function runToEnd(command, args, env = process.env) {
  return new Promise((res) => {
    const child = runChild(command, args, env);
    child.on("error", (e) => { console.error(`stack: ${e.message}`); res(1); });
    child.on("exit", (code) => res(code ?? 1));
  });
}

const docker = (args) => runToEnd("docker", args);

// ---------- infra ----------

async function infra(sub) {
  const base = ["compose", "-p", "phinfra", "-f", INFRA_FILE];
  if (sub === "up") {
    let code = await docker([...base, "up", "-d", "--wait", "--wait-timeout", "180"]);
    if (code !== 0) fail("infra did not become healthy");
    code = await docker([...base, "ps"]);
    return code;
  }
  if (sub === "down") return docker([...base, "down"]); // never -v: the volumes are shared work
  if (sub === "status") return docker([...base, "ps"]);
  return fail("usage: infra up|down|status");
}

// ---------- slot init and reset ----------

const basicAuth = () => `Basic ${Buffer.from(`${MGMT.user}:${MGMT.pass}`).toString("base64")}`;

async function mgmt(method, path, body) {
  const res = await fetch(`${MGMT.url}${path}`, {
    method,
    headers: { authorization: basicAuth(), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok && res.status !== 404) throw new Error(`RabbitMQ management ${method} ${path} gave ${res.status}`);
  return res.status;
}

async function ensureVhost(slot) {
  const vhost = encodeURIComponent(`s${slot}`);
  await mgmt("PUT", `/api/vhosts/${vhost}`);
  await mgmt("PUT", `/api/permissions/${vhost}/ph`, { configure: ".*", write: ".*", read: ".*" });
}

async function withAdminPg(fn) {
  const client = new pg.Client({ connectionString: PG_ADMIN });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

async function ensureDatabases(slot, recreate) {
  await withAdminPg(async (client) => {
    for (const name of DB_NAMES) {
      const db = `${name}_s${slot}`;
      if (recreate) await client.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
      const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
      if (found.rowCount === 0) {
        await client.query(`CREATE DATABASE "${db}"`);
        console.log(`database ${db}: created`);
      } else {
        console.log(`database ${db}: exists`);
      }
    }
  });
}

function s3Client(slot) {
  const env = slotEnv(slot);
  return new S3Client({
    endpoint: env.S3_ENDPOINT, region: env.S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
  });
}

async function deleteBucket(s3, bucket) {
  let token;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key }));
    if (keys.length > 0) await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }));
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
}

async function init(slot) {
  await ensureDatabases(slot, false);
  await ensureVhost(slot);
  console.log(`vhost s${slot}: ready`);
  console.log(`redis db ${slot}: nothing to create`);
  console.log("buckets: created by the services");
}

async function reset(slot) {
  await ensureDatabases(slot, true);
  await mgmt("DELETE", `/api/vhosts/${encodeURIComponent(`s${slot}`)}`);
  await ensureVhost(slot);
  console.log(`vhost s${slot}: recreated`);
  const redis = new Redis(slotEnv(slot).REDIS_URL, { lazyConnect: true });
  try {
    await redis.connect();
    await redis.flushdb(); // this slot's DB only, never FLUSHALL
    // A missing offset key makes a running process restore its own offset (clock.ts), so write 0 explicitly.
    await redis.set("ph:clock:offset_ms", "0");
    console.log(`redis db ${slot}: flushed`);
  } finally { redis.disconnect(); }
  const s3 = s3Client(slot);
  const prefix = `s${slot}-`;
  const { Buckets = [] } = await s3.send(new ListBucketsCommand({}));
  for (const b of Buckets.filter((x) => x.Name?.startsWith(prefix))) {
    await deleteBucket(s3, b.Name);
    console.log(`bucket ${b.Name}: deleted`);
  }
  s3.destroy();
}

// ---------- smoke ----------

async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`ok   ${name}${detail ? `: ${detail}` : ""}`);
    return true;
  } catch (e) {
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

async function smoke(slot) {
  const env = slotEnv(slot, "platform");
  const results = [];
  results.push(await check("postgres", async () => {
    const client = new pg.Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    try {
      await client.query("CREATE TABLE IF NOT EXISTS smoke (k text PRIMARY KEY, v text)");
      await client.query("INSERT INTO smoke VALUES ('a', $1) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [`slot-${slot}`]);
      const r = await client.query("SELECT v FROM smoke WHERE k = 'a'");
      if (r.rows[0]?.v !== `slot-${slot}`) throw new Error("read back a different value");
      return `platform_s${slot}`;
    } finally { await client.end(); }
  }));
  results.push(await check("rabbitmq", async () => {
    const conn = await amqplib.connect(env.RABBITMQ_URL);
    conn.on("error", () => {});
    try {
      const ch = await conn.createChannel();
      await ch.assertQueue("smoke", { durable: true }); // RabbitMQ 4 refuses transient non-exclusive queues
      await ch.purgeQueue("smoke");
      const body = `hello-${slot}`;
      ch.sendToQueue("smoke", Buffer.from(body));
      let msg = false;
      for (let i = 0; i < 20 && !msg; i++) {
        msg = await ch.get("smoke", { noAck: true });
        if (!msg) await sleep(100);
      }
      if (!msg || msg.content.toString() !== body) throw new Error("message not received");
      await ch.deleteQueue("smoke");
      return `vhost s${slot}`;
    } finally { await conn.close(); }
  }));
  results.push(await check("redis", async () => {
    const redis = new Redis(env.REDIS_URL, { lazyConnect: true });
    try {
      await redis.connect();
      await redis.set("smoke:key", `slot-${slot}`, "EX", 60);
      if ((await redis.get("smoke:key")) !== `slot-${slot}`) throw new Error("read back a different value");
      return `db ${slot}`;
    } finally { redis.disconnect(); }
  }));
  results.push(await check("s3", async () => {
    const s3 = s3Client(slot);
    const Bucket = `s${slot}-smoke`;
    try {
      await s3.send(new CreateBucketCommand({ Bucket })).catch((e) => {
        if (!/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(String(e?.name))) throw e;
      });
      await s3.send(new PutObjectCommand({ Bucket, Key: "smoke.txt", Body: `slot-${slot}` }));
      const got = await s3.send(new GetObjectCommand({ Bucket, Key: "smoke.txt" }));
      if ((await got.Body.transformToString()) !== `slot-${slot}`) throw new Error("read back a different object");
      await s3.send(new DeleteObjectCommand({ Bucket, Key: "smoke.txt" }));
      return `bucket ${Bucket}`;
    } finally { s3.destroy(); }
  }));
  if (results.includes(false)) process.exit(1);
}

// ---------- run, kill, ps ----------

function pidDir(slot) {
  const dir = join(TMP, "slots", `s${slot}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const pidFile = (slot, service, entry, instance) => join(pidDir(slot), `${service}-${entry}-${instance}.pid`);

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function runService(slot, service, entry, instance) {
  if (!service || !entry) fail("usage: --slot <n> run <service> <entry> [--instance <k>]");
  const source = service === "simulators" ? `simulators/src/${entry}.ts` : `services/${service}/src/${entry}.ts`;
  if (!existsSync(join(ROOT, source))) fail(`${source} does not exist`);
  const file = pidFile(slot, service, entry, instance);
  if (existsSync(file) && isAlive(Number(readFileSync(file, "utf8")))) fail(`already running (see ${file})`);
  const env = { ...process.env, ...slotEnv(slot, service, entry, instance) };
  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const child = spawn(process.execPath, [tsxCli, "watch", source], { cwd: ROOT, env, stdio: "inherit" });
  writeFileSync(file, String(child.pid));
  const cleanup = () => rmSync(file, { force: true });
  child.on("exit", (code) => { cleanup(); process.exit(code ?? 0); });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { child.kill(); });
}

function killService(slot, service, entry, instance) {
  const file = pidFile(slot, service, entry, instance);
  if (!existsSync(file)) fail(`no pid file ${file}`);
  const pid = Number(readFileSync(file, "utf8"));
  const r = spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "inherit" });
  rmSync(file, { force: true });
  process.exit(r.status ?? 0);
}

function listProcesses(slot) {
  const dir = pidDir(slot);
  const files = readdirSync(dir).filter((f) => f.endsWith(".pid"));
  if (files.length === 0) console.log(`slot ${slot}: nothing running`);
  for (const f of files) {
    const pid = Number(readFileSync(join(dir, f), "utf8"));
    const alive = isAlive(pid);
    console.log(`${f.replace(/\.pid$/, "")} pid=${pid} ${alive ? "running" : "stale"}`);
    if (!alive) rmSync(join(dir, f), { force: true });
  }
}

// ---------- build with a two-slot lock ----------

const LOCK_DIR = join(TMP, "build.lock");
const STALE_MS = 20 * 60 * 1000;

function tryLock(n) {
  const file = join(LOCK_DIR, `${n}.lock`);
  try {
    const fd = openSync(file, "wx");
    writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    closeSync(fd);
    return file;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (Date.now() - statSync(file).mtimeMs > STALE_MS) {
      rmSync(file, { force: true });
      console.log(`build lock ${n}: stale, replacing`);
      return tryLock(n);
    }
    return null;
  }
}

async function build(services) {
  mkdirSync(LOCK_DIR, { recursive: true });
  const pollMs = Number(process.env.STACK_BUILD_POLL_MS ?? 10000);
  let held = null;
  for (;;) {
    held = tryLock(1) ?? tryLock(2);
    if (held) break;
    console.log(`build: both build locks are held, waiting ${pollMs / 1000}s`);
    await sleep(pollMs);
  }
  console.log(`build: took ${held}`);
  try {
    const composeFile = process.env.STACK_COMPOSE_FILE ?? join(ROOT, "docker-compose.yml");
    return await docker(["compose", "-f", composeFile, "build", ...services]);
  } finally {
    rmSync(held, { force: true });
    console.log(`build: released ${held}`);
  }
}

// ---------- main ----------

async function main() {
  const { opts, rest } = parseArgs(process.argv.slice(2));
  const [cmd, ...args] = rest;
  switch (cmd) {
    case "infra": return process.exit(await infra(args[0]));
    case "build": return process.exit(await build(args));
    case "init": return void (await init(requireSlot(opts)));
    case "reset": return void (await reset(requireSlot(opts)));
    case "smoke": return void (await smoke(requireSlot(opts)));
    case "ps": return listProcesses(requireSlot(opts));
    case "env": return printEnv(slotEnv(requireSlot(opts), opts.service));
    case "exec": {
      const slot = requireSlot(opts);
      const cmdline = args[0] === "--" ? args.slice(1) : args;
      if (cmdline.length === 0) fail("usage: --slot <n> exec [--service <name>] -- <command...>");
      const env = { ...process.env, ...slotEnv(slot, opts.service) };
      return process.exit(await runToEnd(cmdline[0], cmdline.slice(1), env));
    }
    case "run": return void (await runService(requireSlot(opts), args[0], args[1], opts.instance));
    case "kill": return killService(requireSlot(opts), args[0], args[1], opts.instance);
    default:
      return fail("commands: infra up|down|status, build [services], --slot <n> init|reset|smoke|env|exec|run|kill|ps");
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

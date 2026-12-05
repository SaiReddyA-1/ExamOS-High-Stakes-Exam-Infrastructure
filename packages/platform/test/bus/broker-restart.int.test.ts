// Test 7 (RATING H1): broker restarted twice while a relay publishes 2,000 outbox rows and a
// consumer applies them. Runs against a private throwaway RabbitMQ container, never the shared
// phinfra broker. Skipped when the docker CLI is not available (inside the tests container).
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import amqplib from "amqplib";
import { sql } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { handleOnce } from "../../src/inbox.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { countRows, createTestDeps, dropSchema, openAdmin, resetSchema, waitFor } from "./helpers.js";

const run = promisify(execFile);
const CONTAINER = "ph-b1-rabbit";
const PRIVATE_URL = "amqp://guest:guest@localhost:25680";
const SCHEMA = "b1t7";
const SERVICE = "b1t7";
const TYPE = "b1t7.item";
const BATCHES = 40;
const PER_BATCH = 50;
const TOTAL = BATCHES * PER_BATCH;

const dockerAvailable = spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { stdio: "ignore" }).status === 0;

let deps: BusDeps | undefined;
const logLines: string[] = [];

async function brokerReady(timeoutMs: number): Promise<void> {
  await waitFor("private broker accepts connections", async () => {
    try {
      const conn = await amqplib.connect(PRIVATE_URL);
      conn.on("error", () => undefined);
      await conn.close();
      return true;
    } catch {
      return false;
    }
  }, timeoutMs, 1_000);
}

async function removeContainer(): Promise<void> {
  await run("docker", ["rm", "-f", CONTAINER]).catch(() => undefined);
}

beforeAll(async () => {
  if (!dockerAvailable) return;
  await removeContainer();
  await run("docker", ["run", "-d", "--name", CONTAINER, "-p", "25680:5672", "rabbitmq:4-management"]);
  await brokerReady(120_000);
  await resetSchema(SCHEMA);
  const logger = pino({ level: "info", base: { service: SERVICE } }, { write: (line: string) => void logLines.push(line) });
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, amqpUrl: PRIVATE_URL, logger });
}, 180_000);

afterAll(async () => {
  if (!dockerAvailable) return;
  await closeBus();
  await deps?.pool.end();
  await dropSchema(SCHEMA);
  await removeContainer();
}, 60_000);

async function produce(d: BusDeps): Promise<void> {
  for (let b = 0; b < BATCHES; b += 1) {
    await d.db.transaction(async (tx) => {
      for (let i = 0; i < PER_BATCH; i += 1) {
        const n = b * PER_BATCH + i;
        await emit(tx, TYPE, 1, `C${String(n).padStart(7, "0")}`, { n });
      }
    });
    await sleep(250);
  }
}

describe.skipIf(!dockerAvailable)("broker restart", () => {
  it("applies every committed row exactly once across two broker restarts, without a process restart", async () => {
    const d = deps;
    if (!d) throw new Error("deps not created");
    const outcomes = { applied: 0, duplicate: 0 };
    subscribeEvents(d, [{ type: TYPE, versions: [1] }], async (env) => {
      const result = await handleOnce(d.db, `${SERVICE}.items`, env, async (tx) => {
        await tx.execute(sql`insert into b1_effects (event_id, note) values (${env.id}, 'applied')`);
      });
      outcomes[result] += 1;
    });
    const admin = await openAdmin(PRIVATE_URL);
    await waitFor("consumer subscribed", async () => ((await admin.queue(`${SERVICE}.events`))?.consumerCount ?? 0) >= 1, 15_000);
    await admin.close();
    startRelay(d);

    const unpublished = (): Promise<number> => countRows(d.pool, "select count(*) as n from outbox where published_at is null");
    const backlog: number[] = [];
    let producerDone = false;
    const producing = produce(d).then(() => {
      producerDone = true;
    });
    for (let restart = 0; restart < 2; restart += 1) {
      await sleep(1_500);
      await run("docker", ["restart", CONTAINER]);
      // The broker is still booting here, so the relay cannot publish: rows committed meanwhile pile up.
      backlog.push(await unpublished());
      expect(producerDone).toBe(false);
      await brokerReady(120_000);
    }
    await producing;

    await waitFor("every row published and applied", async () => {
      const unpublished = await countRows(d.pool, "select count(*) as n from outbox where published_at is null");
      const effects = await countRows(d.pool, "select count(*) as n from b1_effects");
      return unpublished === 0 && effects >= TOTAL;
    }, 180_000, 500);
    await sleep(2_000);

    expect(await countRows(d.pool, "select count(*) as n from outbox")).toBe(TOTAL);
    expect(await countRows(d.pool, "select count(*) as n from b1_effects")).toBe(TOTAL);
    expect(await countRows(d.pool, "select count(distinct event_id) as n from b1_effects")).toBe(TOTAL);
    expect(await countRows(d.pool, "select count(*) as n from inbox")).toBe(TOTAL);
    // A row marked published without a confirm could have been lost; every marked row reached the consumer.
    expect(await countRows(d.pool, "select count(*) as n from outbox o where o.published_at is not null and not exists (select 1 from b1_effects e where e.event_id = o.event_id)")).toBe(0);
    // Same process throughout: the connection manager reconnected after each restart.
    const connects = logLines.filter((l) => l.includes('"msg":"amqp connected"')).length;
    const disconnects = logLines.filter((l) => l.includes('"msg":"amqp disconnected"')).length;
    expect(connects).toBeGreaterThanOrEqual(3);
    expect(disconnects).toBeGreaterThanOrEqual(2);
    expect(outcomes.applied).toBe(TOTAL);
    expect(Math.min(...backlog)).toBeGreaterThan(0);
    process.stdout.write(
      `broker restart: applied=${outcomes.applied} duplicates=${outcomes.duplicate} connects=${connects} disconnects=${disconnects} unpublished-during-outages=${backlog.join(",")}\n`,
    );
  }, 420_000);
});

// Audit C5: a message that kills its consumer process is counted on each redelivery (a copy with
// x-attempts + 1 is republished) and reaches the dead-letter queue after 5 crashes, so the queue does not
// stop. Messages prefetched next to it are not counted (in-flight marks) and are applied exactly once.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { configureOutbox, emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import {
  closeInflightRedis, countRows, createTestDeps, dropSchema, newId, openAdmin, resetSchema, spawnChild, stopChild, waitFor, waitWhileChildRuns,
  type BrokerAdmin, type Child,
} from "./helpers.js";

const SCHEMA = "b1t11";
const SERVICE = "b1t11";
const QUEUE = `${SERVICE}.events`;
const DLQ = `${QUEUE}.dlq`;
const POISON = "b1t11.poison";
const NORMAL = "b1t11.normal";

let deps: BusDeps;
let admin: BrokerAdmin;
const children: Child[] = [];

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(DLQ);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
  configureOutbox(deps);
});

afterAll(async () => {
  await Promise.all(children.map(stopChild));
  await closeBus();
  await deps.pool.end();
  await admin.close();
  closeInflightRedis();
  await dropSchema(SCHEMA);
});

const consumerEnv = {
  B1_MODE: "consumer", B1_SCHEMA: SCHEMA, B1_SERVICE: SERVICE, B1_TYPE: `${POISON},${NORMAL}`,
  B1_POISON_TYPE: POISON, B1_PREFETCH: "4", B1_INFLIGHT: "1",
};

describe("a message that kills the consumer process", () => {
  it("reaches the dead-letter queue after 5 crashes while its neighbours are applied once", async () => {
    // The queue must exist before the relay publishes: start (and stop) one consumer first.
    const first = spawnChild(consumerEnv);
    await waitFor("queue declared", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 30_000);
    await stopChild(first);
    await waitFor("no consumer", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 1) === 0, 15_000);

    const poisonId = newId();
    const normalIds = [newId(), newId(), newId()];
    await deps.db.transaction(async (tx) => {
      await emit(tx, POISON, 1, "C0000001", { n: 0 }, { id: poisonId });
      for (const [i, id] of normalIds.entries()) await emit(tx, NORMAL, 1, `C000000${i + 2}`, { n: i + 1 }, { id });
    });
    startRelay(deps);
    await waitFor("4 messages queued", async () => (await admin.queue(QUEUE))?.messageCount === 4, 20_000);

    let crashes = 0;
    let dead: Awaited<ReturnType<BrokerAdmin["getAll"]>> = [];
    const poisonDead = async (): Promise<boolean> => {
      dead = [...dead, ...(await admin.getAll(DLQ))];
      return dead.some((m) => m.properties.messageId === poisonId);
    };
    const consuming = async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1;
    for (let round = 0; round < 8 && !(await poisonDead()); round += 1) {
      const child = spawnChild(consumerEnv);
      children.push(child);
      // Boot first (tsx, connect, assert the whole topology): on a loaded laptop this alone can take most
      // of 30 s, so the limit for the behaviour under test starts only once the consumer is attached.
      // Each wait ends when the child exits, so no poll from a crashed round runs on into later rounds.
      const booted = await waitWhileChildRuns(child, "consumer attached", async () => (await consuming()) || (await poisonDead()), 90_000);
      const ended = booted !== "done" ? booted : await waitWhileChildRuns(child, "poison dead-lettered", poisonDead, 30_000, 250);
      if (ended !== "done") crashes += 1;
    }

    expect(crashes).toBe(5);
    const msg = dead.find((m) => m.properties.messageId === poisonId);
    expect(msg?.properties.headers?.["x-attempts"]).toBe(5);
    expect(String(msg?.properties.headers?.["x-error"])).toMatch(/redelivered 5 times/);
    expect(msg?.properties.headers?.["x-original-queue"]).toBe(QUEUE);
    expect(await countRows(deps.pool, "select count(*) as n from b1_results where event_id = $1 and result = 'poison-started'", [poisonId])).toBe(5);
    expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [poisonId])).toBe(0);

    await waitFor("neighbours applied", async () =>
      (await countRows(deps.pool, "select count(distinct event_id) as n from b1_effects where event_id = any($1::uuid[])", [normalIds])) === 3, 20_000);
    for (const id of normalIds) {
      expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [id]), id).toBe(1);
    }
    expect(dead.filter((m) => normalIds.includes(String(m.properties.messageId)))).toHaveLength(0);
    await waitFor("queue drained", async () => (await admin.queue(QUEUE))?.messageCount === 0, 10_000);
  }, 180_000);
});

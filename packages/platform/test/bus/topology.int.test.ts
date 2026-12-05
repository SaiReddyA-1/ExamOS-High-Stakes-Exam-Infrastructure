// Startup order: an event published before its consumer has ever started (its queue does not exist
// yet) must still be delivered once the consumer starts. Every process asserts the declared topology
// from @ph/contracts before it publishes, so the consumer's queue already holds the event.
import { EVENT_CATALOGUE } from "@ph/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertTopology, closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { configureOutbox, emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import {
  countRows,
  createTestDeps,
  dropSchema,
  newId,
  openAdmin,
  resetSchema,
  spawnChild,
  stopChild,
  waitFor,
  type BrokerAdmin,
  type Child,
} from "./helpers.js";

const SCHEMA = "b1t9";
const PRODUCER = "registration";
const CONSUMER = "allocation";
const QUEUE = `${CONSUMER}.events`;
const TYPE = "application.confirmed";
const example = EVENT_CATALOGUE.find((e) => e.type === TYPE && e.version === 1)!.example;

let producer: BusDeps;
let admin: BrokerAdmin;
const children: Child[] = [];

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  // A fresh broker for this consumer: its queue and dead-letter queue do not exist.
  await admin.remove(QUEUE);
  await admin.remove(`${QUEUE}.dlq`);
  producer = createTestDeps({ schema: SCHEMA, serviceName: PRODUCER });
});

afterAll(async () => {
  await Promise.all(children.map(stopChild));
  await closeBus();
  await producer.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("declared topology at boot", () => {
  it("assertTopology creates every consumer queue before the process publishes anything", async () => {
    await admin.remove(QUEUE);
    await assertTopology(producer);
    expect(await admin.queue(QUEUE)).toMatchObject({ messageCount: 0, consumerCount: 0 });
    expect(await admin.queue("lookup.events")).not.toBeNull();
    expect(await admin.queue("admitcard.generate.dlq")).not.toBeNull();
    await closeBus();
  }, 30_000);

  it("delivers an event published before the consumer process ever started", async () => {
    await admin.remove(QUEUE);
    expect(await admin.queue(QUEUE)).toBeNull();

    const id = newId();
    configureOutbox(producer);
    await producer.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000123", example, { id }));
    startRelay(producer);
    await waitFor("row published", async () => (await countRows(producer.pool, "select count(*) as n from outbox where event_id = $1 and published_at is not null", [id])) === 1, 20_000);
    await closeBus();

    // No consumer has run yet, and the event waits in its queue.
    expect(await admin.queue(QUEUE)).toMatchObject({ messageCount: 1, consumerCount: 0 });

    const consumer = spawnChild({ B1_MODE: "consumer", B1_SCHEMA: SCHEMA, B1_SERVICE: CONSUMER, B1_TYPE: TYPE });
    children.push(consumer);
    // The child writes its result row after the handler's transaction commits, so wait for that row.
    await waitFor("event applied by the late consumer", async () => (await countRows(producer.pool, "select count(*) as n from b1_results where event_id = $1", [id])) >= 1, 20_000);
    expect(await countRows(producer.pool, "select count(*) as n from b1_results where event_id = $1 and result = 'applied'", [id])).toBe(1);
    expect(await countRows(producer.pool, "select count(*) as n from b1_effects where event_id = $1", [id])).toBe(1);
  }, 60_000);

  it("refuses a binding the declared table does not give a listed service", () => {
    const deps = createTestDeps({ schema: SCHEMA, serviceName: CONSUMER });
    expect(() => subscribeEvents(deps, [{ type: "fee.paid", versions: [1] }], async () => undefined)).toThrow(/does not declare/);
    void deps.pool.end();
  });
});

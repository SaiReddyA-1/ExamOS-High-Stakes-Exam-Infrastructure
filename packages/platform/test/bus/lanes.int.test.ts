// Audit G1 and I3: lookup's fast-lane types arrive on lookup.critical and never on lookup.events, stale
// bindings from older tables are removed on assert (durable vhosts keep them), and subscribeEvents for
// lookup consumes both queues with one handler.
import amqplib from "amqplib";
import { EVENT_CATALOGUE, EVENT_SUBSCRIPTIONS } from "@ph/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertTopology, closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { RABBITMQ_URL, capturingLogger, createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t15";
const QUEUES = ["lookup.events", "lookup.critical", "notifications.events", "scoring.events", "admitcard.events", "registration.events", "payments.events", "allocation.events"];

let admin: BrokerAdmin;
let deps: BusDeps;

const exampleOf = (type: string, version = 1): unknown => EVENT_CATALOGUE.find((e) => e.type === type && e.version === version)?.example;

async function purgeAll(): Promise<void> {
  for (const q of QUEUES) {
    await admin.purge(q);
    await admin.purge(`${q}.dlq`);
  }
}

async function publish(routingKey: string, body: unknown): Promise<void> {
  const conn = await amqplib.connect(RABBITMQ_URL);
  const ch = await conn.createConfirmChannel();
  ch.publish("ph.events", routingKey, Buffer.from(JSON.stringify(body)), { persistent: true });
  await ch.waitForConfirms();
  await conn.close();
}

async function bindStale(queue: string, routingKey: string): Promise<void> {
  const conn = await amqplib.connect(RABBITMQ_URL);
  const ch = await conn.createChannel();
  await ch.bindQueue(queue, "ph.events", routingKey);
  await conn.close();
}

const depth = async (q: string): Promise<number> => (await admin.queue(q))?.messageCount ?? -1;

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  deps = createTestDeps({ schema: SCHEMA, serviceName: "lookup" });
});

afterAll(async () => {
  await closeBus();
  await purgeAll();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("lookup fast lane", () => {
  it("routes the fast-lane types to lookup.critical only, after removing stale bindings", async () => {
    await assertTopology(deps);
    await closeBus();
    // What an older table left on a durable broker.
    await bindStale("lookup.events", "admitcard.invalidated.v1");
    await bindStale("notifications.events", "admitcard.issued.v2");
    await assertTopology(deps);
    await closeBus();
    await purgeAll();

    await publish("admitcard.invalidated.v1", { probe: 1 });
    await publish("result.revision.approved.v1", { probe: 2 });
    await publish("seat.assigned.v1", { probe: 3 });
    await publish("admitcard.issued.v2", { probe: 4 });
    await waitFor("critical lane holds 2", async () => (await depth("lookup.critical")) === 2, 10_000);
    // lookup.events: seat.assigned v1 and admitcard.issued v2, nothing from the fast lane.
    await waitFor("events lane holds 2", async () => (await depth("lookup.events")) === 2, 10_000);
    // notifications reads result.revision.approved, and no longer admitcard.issued v2.
    expect(await depth("notifications.events")).toBe(1);
    await purgeAll();
  }, 30_000);

  it("consumes both lookup queues with one handler", async () => {
    const captured = capturingLogger();
    const consumer = createTestDeps({ schema: SCHEMA, serviceName: "lookup", logger: captured.logger });
    const got: string[] = [];
    subscribeEvents(consumer, [...(EVENT_SUBSCRIPTIONS.lookup ?? [])], async (env) => {
      got.push(env.type);
    });
    await waitFor("a consumer on each lookup queue", async () =>
      ((await admin.queue("lookup.events"))?.consumerCount ?? 0) >= 1 && ((await admin.queue("lookup.critical"))?.consumerCount ?? 0) >= 1, 15_000);

    const invalidated = newId();
    const seat = newId();
    await deps.db.transaction(async (tx) => {
      await emit(tx, "seat.assigned", 1, "C0000123", exampleOf("seat.assigned"), { id: seat });
      await emit(tx, "admitcard.invalidated", 1, "C0000123", exampleOf("admitcard.invalidated"), { id: invalidated });
    });
    startRelay(deps);
    await waitFor("both handled", async () => got.length >= 2, 15_000);
    const queueOf = (id: string) => captured.lines.find((l) => l.msg === "message handled" && l.eventId === id)?.queue;
    expect(queueOf(invalidated)).toBe("lookup.critical");
    expect(queueOf(seat)).toBe("lookup.events");
    await closeBus();
    await consumer.pool.end();
  }, 40_000);
});

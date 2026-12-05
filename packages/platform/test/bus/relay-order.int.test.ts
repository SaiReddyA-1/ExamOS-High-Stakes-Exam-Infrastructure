// Audit G1: the relay publishes unpublished rows by priority (highest first; no priority counts as 5),
// then in seq order, so an urgent job written after a bulk backlog reaches the broker first, and an event
// is not stuck behind bulk jobs. Rows go to a plain queue so arrival order is publish order. Each message
// carries an AMQP timestamp.
import { randomUUID } from "node:crypto";
import amqplib from "amqplib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { startRelay } from "../../src/relay.js";
import { RABBITMQ_URL, createTestDeps, dropSchema, openAdmin, realNow, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t14";
const SERVICE = "b1t14";
const ORDER_QUEUE = "b1t14.order";
const BULK = 250;

let deps: BusDeps;
let admin: BrokerAdmin;

async function addRow(label: string, kind: "event" | "job", priority: number | null): Promise<void> {
  const id = randomUUID();
  const envelope = { id, type: `b1t14.${label}`, version: 1, occurredAt: "2026-12-20T10:00:00+05:30", producer: SERVICE, traceId: "t", subject: label, payload: {} };
  await deps.pool.query(
    "insert into outbox (outbox_id, event_id, kind, exchange, routing_key, priority, envelope, trace_id) values ($1, $2, $3, '', $4, $5, $6, 't')",
    [randomUUID(), id, kind, ORDER_QUEUE, priority, JSON.stringify(envelope)],
  );
}

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  const conn = await amqplib.connect(RABBITMQ_URL);
  const ch = await conn.createChannel();
  await ch.assertQueue(ORDER_QUEUE, { durable: true });
  await ch.purgeQueue(ORDER_QUEUE);
  await ch.close();
  await conn.close();
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.remove(ORDER_QUEUE);
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("relay order", () => {
  it("sends the urgent job first, then the event, then the bulk jobs in seq order", async () => {
    for (let i = 0; i < BULK; i += 1) await addRow(`bulk-${String(i).padStart(3, "0")}`, "job", 1);
    await addRow("event", "event", null);
    await addRow("urgent", "job", 9);

    const before = Math.floor(realNow() / 1000);
    startRelay(deps);
    await waitFor("every row in the queue", async () => (await admin.queue(ORDER_QUEUE))?.messageCount === BULK + 2, 20_000);
    const messages = await admin.getAll(ORDER_QUEUE);
    const subjects = messages.map((m) => (JSON.parse(m.content.toString()) as { subject: string }).subject);

    expect(subjects[0]).toBe("urgent");
    expect(subjects[1]).toBe("event");
    expect(subjects.slice(2)).toEqual(Array.from({ length: BULK }, (_, i) => `bulk-${String(i).padStart(3, "0")}`));
    const stamp = messages[0]?.properties.timestamp as unknown;
    expect(typeof stamp).toBe("number");
    expect(Math.abs(Number(stamp) - before)).toBeLessThanOrEqual(30);
  }, 40_000);

  it("uses the partial index for the relay's query", async () => {
    const client = await deps.pool.connect();
    try {
      await client.query("set enable_seqscan = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        "explain select outbox_id from outbox where published_at is null order by coalesce(priority, 5) desc, seq limit 200 for update skip locked",
      );
      expect(plan.rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain("ix_outbox_relay_order");
    } finally {
      await client.query("reset enable_seqscan");
      client.release();
    }
  });
});

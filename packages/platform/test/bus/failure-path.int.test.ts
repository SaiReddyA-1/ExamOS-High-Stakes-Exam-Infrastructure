// Audit C5 (second hole): when the failure path itself fails (the broker refuses the dead-letter publish
// while the channel stays open), the message is nacked and redelivered, never left unacked or lost. A
// RabbitMQ policy makes the dead-letter queue refuse publishes (max length 0, overflow reject-publish).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { PermanentError } from "../../src/errors.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import {
  RABBITMQ_URL, capturingLogger, closeInflightRedis, createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin,
} from "./helpers.js";

const SCHEMA = "b1t12";
const SERVICE = "b1t12";
const QUEUE = `${SERVICE}.events`;
const DLQ = `${QUEUE}.dlq`;
const TYPE = "b1t12.bad";
const POLICY = "b1t12-dlq-refuses";

let deps: BusDeps;
let admin: BrokerAdmin;
const captured = capturingLogger();
const calls = new Map<string, number>();

function mgmt(): { base: string; auth: string; vhost: string } {
  const u = new URL(process.env.RABBITMQ_MGMT_URL ?? "");
  const auth = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}`;
  const vhost = decodeURIComponent(new URL(RABBITMQ_URL).pathname.slice(1)) || "/";
  return { base: `${u.protocol}//${u.host}`, auth, vhost };
}

async function policy(method: "PUT" | "DELETE"): Promise<void> {
  const m = mgmt();
  const res = await fetch(`${m.base}/api/policies/${encodeURIComponent(m.vhost)}/${POLICY}`, {
    method,
    headers: { authorization: m.auth, "content-type": "application/json" },
    body: method === "PUT"
      ? JSON.stringify({ pattern: `^${DLQ.replaceAll(".", "\\.")}$`, definition: { "max-length": 0, overflow: "reject-publish" }, "apply-to": "queues", priority: 100 })
      : undefined,
  });
  if (!res.ok && !(method === "DELETE" && res.status === 404)) throw new Error(`policy ${method} answered ${res.status}`);
}

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(DLQ);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, retryTestTier: true, logger: captured.logger, inflight: true });
  subscribeEvents(deps, [{ type: TYPE, versions: [1] }], async (env) => {
    calls.set(env.id, (calls.get(env.id) ?? 0) + 1);
    throw new PermanentError("payload can never be applied");
  });
  await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
  await policy("PUT");
  startRelay(deps);
});

afterAll(async () => {
  await policy("DELETE");
  await closeBus();
  await deps.pool.end();
  await admin.close();
  closeInflightRedis();
  await dropSchema(SCHEMA);
});

describe("a failure in the failure path", () => {
  it("nacks and redelivers until the dead-letter publish succeeds, with exactly one dead-letter copy", async () => {
    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000001", { n: 1 }, { id }));
    const lines = () => captured.lines.filter((l) => l.msg === "message handled" && l.eventId === id);
    await waitFor("two refused dead-letter publishes", async () => lines().filter((l) => l.outcome === "requeued").length >= 2, 30_000, 100);

    // Not lost and not stuck: refused, nacked, delivered again.
    expect((await admin.queue(DLQ))?.messageCount).toBe(0);
    expect(calls.get(id) ?? 0).toBeGreaterThanOrEqual(1);
    expect(String(lines().find((l) => l.outcome === "requeued")?.reason)).toMatch(/nack|reject|refus/i);

    await policy("DELETE");
    let dead: Awaited<ReturnType<BrokerAdmin["getAll"]>> = [];
    await waitFor("dead letter once the queue accepts it", async () => {
      dead = [...dead, ...(await admin.getAll(DLQ))];
      return dead.some((m) => m.properties.messageId === id);
    }, 30_000, 250);
    await waitFor("queue drained", async () => (await admin.queue(QUEUE))?.messageCount === 0, 10_000);
    dead = [...dead, ...(await admin.getAll(DLQ))];
    expect(dead.filter((m) => m.properties.messageId === id)).toHaveLength(1);
    // The redeliveries were counted, so the handler never ran more than the 5 attempts a message has.
    expect(calls.get(id) ?? 0).toBeLessThanOrEqual(5);
    // The line is written after the alert row and the ack, so it can trail the dead-letter copy a little.
    await waitFor("dead-letter line", async () => lines().some((l) => l.outcome === "dead-letter"), 10_000);
    expect(lines().filter((l) => l.outcome === "dead-letter")).toHaveLength(1);
  }, 90_000);
});

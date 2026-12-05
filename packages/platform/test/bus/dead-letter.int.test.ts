// Test 4: a permanent error lands in the dead-letter queue with the three headers and one ops.alert row.
// Also: an error that never stops is dead-lettered after 5 attempts, and a body that is not an envelope is dead-lettered at once.
import { setTimeout as sleep } from "node:timers/promises";
import type { GetMessage } from "amqplib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { PermanentError } from "../../src/errors.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t4";
const SERVICE = "b1t4";
const QUEUE = `${SERVICE}.events`;
const DLQ = `${QUEUE}.dlq`;
const PERMANENT = "b1t4.permanent";
const ALWAYS_FAILS = "b1t4.always-fails";

let deps: BusDeps;
let admin: BrokerAdmin;
const calls = new Map<string, number>();
const dead: GetMessage[] = [];

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(DLQ);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, retryTestTier: true });
  subscribeEvents(
    deps,
    [
      { type: PERMANENT, versions: [1] },
      { type: ALWAYS_FAILS, versions: [1] },
    ],
    async (env) => {
      calls.set(env.id, (calls.get(env.id) ?? 0) + 1);
      if (env.type === PERMANENT) throw new PermanentError("seat number is not a number");
      throw new Error("vendor said no");
    },
  );
  await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
  startRelay(deps);
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

/** Drains the dead-letter queue into `dead` and returns the copy with this message id. */
async function deadLetterFor(messageId: string | undefined, timeoutMs: number): Promise<GetMessage> {
  let found: GetMessage | undefined;
  await waitFor(`dead letter ${messageId ?? "(no id)"}`, async () => {
    dead.push(...(await admin.getAll(DLQ)));
    found = dead.find((m) => m.properties.messageId === messageId);
    return found !== undefined;
  }, timeoutMs, 250);
  if (!found) throw new Error("unreachable");
  return found;
}

async function alertsFor(queryValue: string | null): Promise<{ subject: string; payload: { code: string; context: Record<string, unknown> } }[]> {
  const res = await deps.pool.query<{ envelope: { subject: string; payload: { code: string; context: Record<string, unknown> } } }>(
    "select envelope from outbox where envelope->>'type' = 'ops.alert' and envelope->'payload'->'context'->>'eventId' is not distinct from $1",
    [queryValue],
  );
  return res.rows.map((r) => r.envelope);
}

describe("dead-letter queue", () => {
  it("sends a permanent error to the dead-letter queue with headers and one alert", async () => {
    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, PERMANENT, 1, "C0000001", { n: 1 }, { id }));
    const msg = await deadLetterFor(id, 15_000);

    expect(msg.properties.headers?.["x-error"]).toBe("seat number is not a number");
    expect(msg.properties.headers?.["x-attempts"]).toBe(1);
    expect(msg.properties.headers?.["x-original-queue"]).toBe(QUEUE);
    expect(JSON.parse(msg.content.toString()).id).toBe(id);
    expect(calls.get(id)).toBe(1);
    await sleep(500);
    const alerts = await alertsFor(id);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.payload.code).toBe("DEAD_LETTER");
    expect(alerts[0]?.payload.context).toMatchObject({ queue: QUEUE, dlq: DLQ, type: PERMANENT, attempts: 1 });
  }, 30_000);

  it("dead-letters an unknown error after 5 attempts", async () => {
    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, ALWAYS_FAILS, 1, "C0000002", { n: 2 }, { id }));
    const msg = await deadLetterFor(id, 30_000);

    expect(calls.get(id)).toBe(5);
    expect(msg.properties.headers?.["x-attempts"]).toBe(5);
    expect(msg.properties.headers?.["x-error"]).toBe("vendor said no");
    expect(msg.properties.headers?.["x-original-queue"]).toBe(QUEUE);
    expect(await alertsFor(id)).toHaveLength(1);
  }, 45_000);

  it("dead-letters a body that is not an envelope without calling the handler", async () => {
    const before = [...calls.values()].reduce((a, b) => a + b, 0);
    const garbageId = newId();
    await admin.publishRaw(QUEUE, Buffer.from(`not json ${garbageId}`));
    let msg: GetMessage | undefined;
    await waitFor("garbage in the dead-letter queue", async () => {
      dead.push(...(await admin.getAll(DLQ)));
      msg = dead.find((m) => m.content.toString().includes(garbageId));
      return msg !== undefined;
    }, 15_000, 250);

    expect(msg?.properties.headers?.["x-error"]).toBe("message body is not JSON");
    expect(msg?.properties.headers?.["x-original-queue"]).toBe(QUEUE);
    expect([...calls.values()].reduce((a, b) => a + b, 0)).toBe(before);
    await waitFor("alert for the garbage", async () => (await alertsFor(null)).length >= 1, 5_000);
    expect((await alertsFor(null))[0]?.subject).toBe(QUEUE);
  }, 30_000);
});

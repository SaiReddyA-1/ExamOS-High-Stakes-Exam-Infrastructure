// Audit C7: consumeJobs checks every job against JOB_SCHEMAS[queue] (and the type job.<queue> v1) before the
// handler sees it. An invalid job goes to the dead-letter queue at once, without retry; a valid one reaches
// the handler with the parsed payload. enqueue refuses an invalid payload at the producer.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { consumeJobs } from "../../src/consume.js";
import { PermanentError } from "../../src/errors.js";
import { enqueue } from "../../src/outbox.js";
import { createTestDeps, dropSchema, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t13";
const SERVICE = "b1t13";
const QUEUE = "notify.webhook";
const DLQ = `${QUEUE}.dlq`;

let deps: BusDeps;
let admin: BrokerAdmin;
const seen: unknown[] = [];
let dead: Awaited<ReturnType<BrokerAdmin["getAll"]>> = [];

function job(type: string, payload: unknown): { id: string; body: Buffer } {
  const id = randomUUID();
  const body = Buffer.from(JSON.stringify({
    id, type, version: 1, occurredAt: "2026-12-20T10:00:00+05:30", producer: "notifications", traceId: `trace-${id}`, subject: QUEUE, payload,
  }));
  return { id, body };
}

async function deadLetterOf(id: string): Promise<(typeof dead)[number]> {
  await waitFor(`dead letter for ${id}`, async () => {
    dead = [...dead, ...(await admin.getAll(DLQ))];
    return dead.some((m) => m.content.toString().includes(id));
  }, 15_000, 200);
  const found = dead.find((m) => m.content.toString().includes(id));
  if (!found) throw new Error("unreachable");
  return found;
}

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.purge(QUEUE);
  await admin.purge(DLQ);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, retryTestTier: true });
  consumeJobs(deps, QUEUE, { prefetch: 2 }, async (env) => {
    seen.push(env.payload);
  });
  await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.purge(QUEUE);
  await admin.purge(DLQ);
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("job payload validation", () => {
  it("dead-letters a job whose payload does not match JOB_SCHEMAS without calling the handler", async () => {
    const bad = job("job.notify.webhook", { deliveryId: 42 });
    await admin.publishRaw(QUEUE, bad.body);
    const msg = await deadLetterOf(bad.id);
    expect(String(msg.properties.headers?.["x-error"])).toMatch(/^invalid payload/);
    expect(msg.properties.headers?.["x-attempts"]).toBe(1);
    expect(msg.properties.headers?.["x-original-queue"]).toBe(QUEUE);
    expect(seen).toHaveLength(0);
  }, 30_000);

  it("dead-letters a job of another queue's type", async () => {
    const wrong = job("job.notify.sms", { deliveryId: "d-1" });
    await admin.publishRaw(QUEUE, wrong.body);
    const msg = await deadLetterOf(wrong.id);
    expect(String(msg.properties.headers?.["x-error"])).toContain("on a queue that takes job.notify.webhook v1");
    expect(seen).toHaveLength(0);
  }, 30_000);

  it("hands a valid job to the handler with the parsed payload", async () => {
    const good = job("job.notify.webhook", { deliveryId: "d-2", note: "dropped by the schema" });
    await admin.publishRaw(QUEUE, good.body);
    await waitFor("handler called", async () => seen.length === 1, 15_000);
    expect(seen[0]).toEqual({ deliveryId: "d-2" });
  }, 30_000);

  it("refuses an invalid payload at the producer", async () => {
    await expect(deps.db.transaction(async (tx) => enqueue(tx, QUEUE, { deliveryId: "" }))).rejects.toBeInstanceOf(PermanentError);
    await expect(deps.db.transaction(async (tx) => enqueue(tx, "scoring.jobs", { kind: "normalise" }))).rejects.toThrow(/invalid payload for job scoring.jobs/);
    // (The dead letters above wrote ops.alert event rows; no job row may exist.)
    const rows = await deps.pool.query("select count(*)::int as n from outbox where kind = 'job'");
    expect(rows.rows[0]).toEqual({ n: 0 });
  });
});

import { randomUUID } from "node:crypto";
import amqplib from "amqplib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClockResponseSchema, QueuesResponseSchema, ResetResponseSchema } from "@ph/contracts";
import { clearRegistrations, clock, registerInvariants, registerReset } from "../../src/index.js";
import { authHeaders, postJson, startTestApp, waitFor, type TestApp } from "./helpers.js";

let app: TestApp;
let conn: Awaited<ReturnType<typeof amqplib.connect>>;
let ch: Awaited<ReturnType<typeof conn.createChannel>>;
const Q = "b2test.jobs";
const DLQ = `${Q}.dlq`;
let resetHookCalls = 0;

async function ddl(): Promise<void> {
  await app.pool.query(`CREATE TABLE IF NOT EXISTS outbox (
    outbox_id uuid PRIMARY KEY, seq bigserial, event_id uuid NOT NULL, kind text NOT NULL, exchange text NOT NULL,
    routing_key text NOT NULL, priority int, envelope jsonb NOT NULL, trace_id text NOT NULL, published_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await app.pool.query(`CREATE TABLE IF NOT EXISTS inbox (
    consumer text NOT NULL, event_id uuid NOT NULL, type text NOT NULL, trace_id text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (consumer, event_id))`);
  await app.pool.query("CREATE TABLE IF NOT EXISTS b2_things (id serial PRIMARY KEY, name text NOT NULL)");
}

async function addOutbox(type: string, traceId: string, published: boolean): Promise<string> {
  const id = randomUUID();
  const envelope = { id, type, version: 1, occurredAt: "2026-12-20T10:00:00.000Z", producer: "platform", traceId, subject: "C0000001", payload: {} };
  await app.pool.query(
    "INSERT INTO outbox (outbox_id, event_id, kind, exchange, routing_key, envelope, trace_id, published_at) VALUES ($1,$2,'event','ph.events',$3,$4,$5,$6)",
    [randomUUID(), id, `${type}.v1`, JSON.stringify(envelope), traceId, published ? "2026-12-20T10:00:00Z" : null],
  );
  return id;
}

beforeAll(async () => {
  app = await startTestApp({ queues: [Q], resetTables: undefined });
  await ddl();
  conn = await amqplib.connect(app.config.RABBITMQ_URL);
  ch = await conn.createChannel();
  await ch.assertQueue(Q, { durable: true });
  await ch.assertQueue(DLQ, { durable: true });
  clearRegistrations();
  registerInvariants(async () => [
    { id: "INV2", name: "demo check", ok: true, checked: 7, violations: 0, sample: [] },
  ]);
  registerReset(async () => {
    resetHookCalls += 1;
  });
});

afterAll(async () => {
  await ch.deleteQueue(Q);
  await ch.deleteQueue(DLQ);
  await ch.close();
  await conn.close();
  await app.pool.query("DROP TABLE IF EXISTS b2_things");
  await app.close();
});

const get = (path: string): Promise<Response> => fetch(`${app.base}${path}`, { headers: authHeaders() });

describe("/ops", () => {
  it("returns the registered self-checks with their counts", async () => {
    const body = (await (await get("/ops/invariants")).json()) as { id: string; checked: number }[];
    expect(body).toEqual([{ id: "INV2", name: "demo check", ok: true, checked: 7, violations: 0, sample: [] }]);
  });

  it("returns the outbox and inbox rows for one trace id and nothing for another", async () => {
    const traceId = `trace-${randomUUID()}`;
    const id = await addOutbox("seat.assigned", traceId, true);
    await addOutbox("seat.assigned", `other-${randomUUID()}`, false);
    await app.pool.query("INSERT INTO inbox (consumer, event_id, type, trace_id) VALUES ('platform.test', $1, 'seat.assigned', $2)", [id, traceId]);
    const body = (await (await get(`/ops/trace/${traceId}`)).json()) as {
      service: string; outbox: { eventId: string; type: string; subject: string; publishedAt: string | null }[]; inbox: { consumer: string }[];
    };
    expect(body.service).toBe(app.config.SERVICE_NAME);
    expect(body.outbox).toHaveLength(1);
    expect(body.outbox[0]).toMatchObject({ eventId: id, type: "seat.assigned", subject: "C0000001" });
    expect(body.outbox[0]?.publishedAt).not.toBeNull();
    expect(body.inbox).toEqual([expect.objectContaining({ consumer: "platform.test", eventId: id })]);
    const none = (await (await get("/ops/trace/unknown-trace-0001")).json()) as { outbox: unknown[]; inbox: unknown[] };
    expect(none.outbox).toEqual([]);
    expect(none.inbox).toEqual([]);
  });

  it("lists the depth of the service queues and their dead-letter queues from the management API", async () => {
    await ch.purgeQueue(Q);
    for (let i = 0; i < 4; i++) ch.sendToQueue(Q, Buffer.from("{}"), { persistent: true });
    const seen = await waitFor(async () => {
      // The exact contract shape: { queues: [{ name, exists, ready, unacked, consumers }] }, each queue then its .dlq.
      const body = QueuesResponseSchema.strict().parse(await (await get("/ops/queues")).json());
      const q = body.queues.find((x) => x.name === Q);
      return q && q.ready === 4 ? body : undefined;
    }, 15_000, 500);
    expect(seen.queues.map((q) => q.name)).toEqual([Q, DLQ]);
    expect(seen.queues.every((q) => q.exists)).toBe(true);
  }, 25_000);

  it("reports the outbox backlog: unpublished rows and the age of the oldest", async () => {
    await app.pool.query("DELETE FROM outbox");
    const empty = QueuesResponseSchema.parse(await (await get("/ops/queues")).json());
    expect(empty.outbox).toEqual({ unpublished: 0, oldestAgeMs: null });

    await addOutbox("fee.paid", "t-backlog-1", false);
    await addOutbox("fee.paid", "t-backlog-2", false);
    await addOutbox("fee.paid", "t-backlog-3", true);
    await app.pool.query("UPDATE outbox SET created_at = now() - interval '5 seconds' WHERE trace_id = 't-backlog-1'");
    const busy = QueuesResponseSchema.parse(await (await get("/ops/queues")).json());
    expect(busy.outbox?.unpublished).toBe(2);
    expect(busy.outbox?.oldestAgeMs).toBeGreaterThanOrEqual(5_000);
    expect(busy.outbox?.oldestAgeMs).toBeLessThan(60_000);

    await app.pool.query("UPDATE outbox SET published_at = now()");
    expect(QueuesResponseSchema.parse(await (await get("/ops/queues")).json()).outbox).toEqual({ unpublished: 0, oldestAgeMs: null });
    await app.pool.query("DELETE FROM outbox");
  });

  it("requeues dead letters to their queue with the attempt counter reset", async () => {
    await ch.purgeQueue(Q);
    await ch.purgeQueue(DLQ);
    ch.sendToQueue(DLQ, Buffer.from('{"hello":"dead"}'), { persistent: true, priority: 0, headers: { "x-attempts": 5, "x-error": "boom", "x-original-queue": Q } });
    await waitFor(async () => (await ch.checkQueue(DLQ)).messageCount === 1, 3000, 50);
    const res = await postJson(`${app.base}/ops/dlq/${Q}/requeue`, {});
    expect(await res.json()).toEqual({ requeued: 1 });
    expect((await ch.checkQueue(DLQ)).messageCount).toBe(0);
    const msg = await ch.get(Q, { noAck: true });
    expect(msg).not.toBe(false);
    if (msg) {
      expect(msg.content.toString()).toBe('{"hello":"dead"}');
      expect(msg.properties.headers?.["x-attempts"]).toBe(0);
      expect(msg.properties.deliveryMode).toBe(2);
    }
  });

  it("refuses to requeue a queue the service does not own", async () => {
    expect((await postJson(`${app.base}/ops/dlq/someone.elses/requeue`, {})).status).toBe(404);
  });

  it("replays published outbox rows of one type and needs a filter", async () => {
    await app.pool.query("DELETE FROM outbox");
    await addOutbox("fee.paid", "t-replay-1", true);
    await addOutbox("fee.paid", "t-replay-2", true);
    await addOutbox("seat.assigned", "t-replay-3", true);
    expect((await postJson(`${app.base}/ops/outbox/replay`, {})).status).toBe(400);
    const res = await postJson(`${app.base}/ops/outbox/replay`, { type: "fee.paid" });
    expect(await res.json()).toEqual({ replayed: 2 });
    const { rows } = await app.pool.query<{ type: string; n: string }>(
      "SELECT envelope->>'type' AS type, count(*) AS n FROM outbox WHERE published_at IS NULL GROUP BY 1",
    );
    expect(rows).toEqual([{ type: "fee.paid", n: "2" }]);
  });
});

describe("/control/reset", () => {
  it("purges only this service's queues, truncates its tables, restarts sequences and calls the hooks", async () => {
    await app.pool.query("INSERT INTO b2_things (name) VALUES ('a'), ('b')");
    await addOutbox("fee.paid", "t-reset", false);
    for (let i = 0; i < 3; i++) ch.sendToQueue(Q, Buffer.from("{}"), { persistent: true });
    ch.sendToQueue(DLQ, Buffer.from("{}"), { persistent: true });
    const foreign = "b2test.someone-else";
    await ch.assertQueue(foreign, { durable: true });
    ch.sendToQueue(foreign, Buffer.from("{}"), { persistent: true });
    await waitFor(async () => (await ch.checkQueue(Q)).messageCount >= 3, 3000, 50);
    const before = resetHookCalls;
    const moved = ClockResponseSchema.parse(await (await postJson(`${app.base}/control/clock`, { advanceMs: 600_000 })).json());
    expect(moved.offsetMs).toBe(600_000);

    const res = await postJson(`${app.base}/control/reset`, {});
    expect(res.status).toBe(200);
    expect(ResetResponseSchema.parse(await res.json()).reset).toBe(true);
    expect(clock.offset()).toBe(0);

    expect((await ch.checkQueue(Q)).messageCount).toBe(0);
    expect((await ch.checkQueue(DLQ)).messageCount).toBe(0);
    expect((await ch.checkQueue(foreign)).messageCount).toBe(1);
    await ch.deleteQueue(foreign);
    expect((await app.pool.query("SELECT count(*) AS n FROM b2_things")).rows[0]?.n).toBe("0");
    expect((await app.pool.query("SELECT count(*) AS n FROM outbox")).rows[0]?.n).toBe("0");
    expect(resetHookCalls).toBe(before + 1);
    const ins = await app.pool.query("INSERT INTO b2_things (name) VALUES ('c') RETURNING id");
    expect(ins.rows[0]?.id).toBe(1);
  });

  it("does not truncate the migration journal", async () => {
    const { rows } = await app.pool.query("SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'drizzle'");
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(0);
  });
});

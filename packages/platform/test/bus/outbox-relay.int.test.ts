// Test 1: an outbox row is published once committed and never when the transaction rolls back.
import { setTimeout as sleep } from "node:timers/promises";
import { getTableConfig } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Envelope } from "@ph/contracts";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { inboxTable } from "../../src/inbox.js";
import { emit, outboxTable } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { countRows, createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t1";
const SERVICE = "b1t1";
const QUEUE = `${SERVICE}.events`;
const TYPE = "b1t1.thing";

let deps: BusDeps;
let admin: BrokerAdmin;

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(`${QUEUE}.dlq`);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

async function columnsOf(table: string): Promise<string[]> {
  const res = await deps.pool.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by column_name",
    [SCHEMA, table],
  );
  return res.rows.map((r) => r.column_name);
}

describe("outbox and relay", () => {
  it("test tables match the Drizzle definitions services migrate from", async () => {
    expect(await columnsOf("outbox")).toEqual(getTableConfig(outboxTable).columns.map((c) => c.name).sort());
    expect(await columnsOf("inbox")).toEqual(getTableConfig(inboxTable).columns.map((c) => c.name).sort());
  });

  it("publishes a committed row once and never a rolled-back one", async () => {
    const seen: { env: Envelope; traceInHandler: string }[] = [];
    subscribeEvents(deps, [{ type: TYPE, versions: [1] }], async (env) => {
      seen.push({ env, traceInHandler: deps.currentTraceId() });
    });
    await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
    expect(() => subscribeEvents(deps, [{ type: "b1t1.other", versions: [1] }], async () => undefined)).toThrow("already has a consumer");
    startRelay(deps);

    const committedId = newId();
    const rolledBackId = newId();
    await deps.withTrace("trace-b1t1", () =>
      deps.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000001", { n: 1 }, { id: committedId })),
    );
    await expect(
      deps.db.transaction(async (tx) => {
        await emit(tx, TYPE, 1, "C0000002", { n: 2 }, { id: rolledBackId });
        throw new Error("rollback on purpose");
      }),
    ).rejects.toThrow("rollback on purpose");

    await waitFor("the committed event", async () => seen.length >= 1, 10_000);
    await sleep(1_500);

    expect(seen.map((s) => s.env.id)).toEqual([committedId]);
    expect(seen[0]?.env).toMatchObject({ type: TYPE, version: 1, producer: SERVICE, subject: "C0000001", payload: { n: 1 } });
    expect(seen[0]?.env.occurredAt).toBe("2026-12-20T04:30:00.000Z");
    expect(seen[0]?.traceInHandler).toBe("trace-b1t1");
    expect(await countRows(deps.pool, "select count(*) as n from outbox where event_id = $1 and published_at is not null", [committedId])).toBe(1);
    expect(await countRows(deps.pool, "select count(*) as n from outbox where event_id = $1", [rolledBackId])).toBe(0);
  }, 40_000);
});

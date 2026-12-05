// Test 6: consumer killed after commit and before ack. The redelivery returns "duplicate" and the
// effect row count stays 1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { emit } from "../../src/outbox.js";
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

const SCHEMA = "b1t6";
const SERVICE = "b1t6";
const QUEUE = `${SERVICE}.events`;
const TYPE = "b1t6.thing";

let deps: BusDeps;
let admin: BrokerAdmin;
const children: Child[] = [];

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(`${QUEUE}.dlq`);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
  startRelay(deps);
});

afterAll(async () => {
  await Promise.all(children.map(stopChild));
  await closeBus();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

async function resultsFor(id: string): Promise<string[]> {
  const res = await deps.pool.query<{ result: string }>("select result from b1_results where event_id = $1", [id]);
  return res.rows.map((r) => r.result);
}

describe("consumer crash between commit and ack", () => {
  it("skips the redelivery through the inbox", async () => {
    const consumerEnv = { B1_MODE: "consumer", B1_SCHEMA: SCHEMA, B1_SERVICE: SERVICE, B1_TYPE: TYPE };
    const crashing = spawnChild({ ...consumerEnv, B1_CRASH_AT: "consume.after-handler" });
    children.push(crashing);
    await waitFor("crashing consumer subscribed", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 20_000);

    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000001", { n: 1 }, { id }));
    await crashing.exited;
    expect(crashing.output.join("")).toContain("crash at consume.after-handler");
    expect(await resultsFor(id)).toEqual(["applied"]);
    // Committed but never acked: the broker puts it back.
    await waitFor("message back in the queue", async () => (await admin.queue(QUEUE))?.messageCount === 1, 15_000);

    const healthy = spawnChild(consumerEnv);
    children.push(healthy);
    await waitFor("redelivery handled", async () => (await resultsFor(id)).length >= 2, 20_000);

    expect(await resultsFor(id)).toEqual(["applied", "duplicate"]);
    expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [id])).toBe(1);
    await waitFor("queue drained", async () => (await admin.queue(QUEUE))?.messageCount === 0, 5_000);
  }, 60_000);
});

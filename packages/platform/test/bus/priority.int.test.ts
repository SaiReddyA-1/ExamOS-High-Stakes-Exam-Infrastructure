// Test 5: a priority 9 job overtakes 50 queued priority 1 jobs (x-max-priority 10, prefetch 1).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { consumeJobs } from "../../src/consume.js";
import { enqueue } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { createTestDeps, dropSchema, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t5";
const SERVICE = "b1t5";
const QUEUE = "admitcard.generate";

let deps: BusDeps;
let admin: BrokerAdmin;

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.purge(QUEUE);
  await admin.purge(`${QUEUE}.dlq`);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
  startRelay(deps);
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.purge(QUEUE);
  await admin.close();
  await dropSchema(SCHEMA);
});

const depth = async (): Promise<number> => (await admin.queue(QUEUE))?.messageCount ?? -1;

describe("job priorities", () => {
  it("rejects a priority the queue cannot honour", async () => {
    await expect(deps.db.transaction(async (tx) => enqueue(tx, QUEUE, { candidateId: "C0000001", cardVersion: 1 }, { priority: 11 }))).rejects.toThrow("not valid");
    await expect(deps.db.transaction(async (tx) => enqueue(tx, "scanning.ingest", { sheetId: "s1" }, { priority: 5 }))).rejects.toThrow("not valid");
  });

  it("delivers the urgent job before 50 bulk jobs already waiting", async () => {
    await deps.db.transaction(async (tx) => {
      for (let i = 1; i <= 50; i += 1) {
        await enqueue(tx, QUEUE, { candidateId: `C${String(i).padStart(7, "0")}`, cardVersion: 1 }, { priority: 1 });
      }
    });
    await waitFor("50 bulk jobs queued", async () => (await depth()) === 50, 15_000);
    await deps.db.transaction(async (tx) => enqueue(tx, QUEUE, { candidateId: "C0000999", cardVersion: 9 }, { priority: 9 }));
    await waitFor("urgent job queued", async () => (await depth()) === 51, 15_000);

    const order: string[] = [];
    consumeJobs(deps, QUEUE, { prefetch: 1 }, async (env) => {
      order.push((env.payload as { candidateId: string }).candidateId);
    });
    await waitFor("all 51 jobs consumed", async () => order.length === 51, 20_000);

    expect(order[0]).toBe("C0000999");
    expect(order.slice(1)).toEqual(Array.from({ length: 50 }, (_, i) => `C${String(i + 1).padStart(7, "0")}`));
  }, 60_000);
});

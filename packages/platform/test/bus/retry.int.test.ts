// Test 3: a handler that throws twice then succeeds is applied once, after the waits (1 s test tier).
import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { RetryableError } from "../../src/errors.js";
import { handleOnce } from "../../src/inbox.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { countRows, createTestDeps, dropSchema, newId, openAdmin, realNow, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t3";
const SERVICE = "b1t3";
const QUEUE = `${SERVICE}.events`;
const TYPE = "b1t3.thing";

let deps: BusDeps;
let admin: BrokerAdmin;

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(`${QUEUE}.dlq`);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, retryTestTier: true });
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("retry through the wait tier", () => {
  it("applies once after two retryable failures", async () => {
    const callTimes: number[] = [];
    const results: string[] = [];
    subscribeEvents(deps, [{ type: TYPE, versions: [1] }], async (env) => {
      callTimes.push(realNow());
      if (callTimes.length <= 2) throw new RetryableError(`prerequisite: not there yet (call ${callTimes.length})`);
      results.push(
        await handleOnce(deps.db, `${SERVICE}.effects`, env, async (tx) => {
          await tx.execute(sql`insert into b1_effects (event_id, note) values (${env.id}, 'applied')`);
        }),
      );
    });
    await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
    startRelay(deps);

    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000001", { n: 1 }, { id }));
    await waitFor("third call succeeds", async () => results.length >= 1, 20_000);
    await sleep(1_500);

    expect(callTimes).toHaveLength(3);
    expect(results).toEqual(["applied"]);
    // Each retry sat in ph.wait.1s for its TTL before coming back.
    const [first = 0, second = 0, third = 0] = callTimes;
    expect(second - first).toBeGreaterThanOrEqual(900);
    expect(third - second).toBeGreaterThanOrEqual(900);
    expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [id])).toBe(1);
    expect((await admin.queue(`${QUEUE}.dlq`))?.messageCount).toBe(0);
  }, 40_000);
});

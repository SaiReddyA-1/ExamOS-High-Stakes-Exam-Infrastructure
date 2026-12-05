// Test 2: relay killed after publish and before marking. The row is published again after restart
// and the consumer applies it once.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { handleOnce } from "../../src/inbox.js";
import { emit } from "../../src/outbox.js";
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

const SCHEMA = "b1t2";
const SERVICE = "b1t2";
const QUEUE = `${SERVICE}.events`;
const TYPE = "b1t2.thing";

let deps: BusDeps;
let admin: BrokerAdmin;
const children: Child[] = [];

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(`${QUEUE}.dlq`);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE });
});

afterAll(async () => {
  await Promise.all(children.map(stopChild));
  await closeBus();
  await deps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("relay crash between confirm and mark", () => {
  it("republishes the row after restart and the consumer applies it once", async () => {
    const results: string[] = [];
    subscribeEvents(deps, [{ type: TYPE, versions: [1] }], async (env) => {
      results.push(
        await handleOnce(deps.db, `${SERVICE}.effects`, env, async (tx) => {
          await tx.execute(sql`insert into b1_effects (event_id, note) values (${env.id}, 'applied')`);
        }),
      );
    });
    await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);

    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, TYPE, 1, "C0000001", { n: 1 }, { id }));

    const crashing = spawnChild({ B1_MODE: "relay", B1_SCHEMA: SCHEMA, B1_SERVICE: SERVICE, B1_CRASH_AT: "relay.after-publish" });
    children.push(crashing);
    await crashing.exited;
    expect(crashing.output.join("")).toContain("crash at relay.after-publish");

    // The broker confirmed the message, the process died before marking it: published, not marked.
    await waitFor("first delivery", async () => results.length >= 1, 10_000);
    expect(await countRows(deps.pool, "select count(*) as n from outbox where event_id = $1 and published_at is null", [id])).toBe(1);

    const healthy = spawnChild({ B1_MODE: "relay", B1_SCHEMA: SCHEMA, B1_SERVICE: SERVICE });
    children.push(healthy);
    await waitFor("row marked published", async () => (await countRows(deps.pool, "select count(*) as n from outbox where event_id = $1 and published_at is not null", [id])) === 1, 20_000);
    await waitFor("second delivery", async () => results.length >= 2, 10_000);

    expect(results).toEqual(["applied", "duplicate"]);
    expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [id])).toBe(1);
  }, 60_000);
});

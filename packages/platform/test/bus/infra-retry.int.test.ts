// Audit E4: a handler that fails because a dependency is down does not use up the message's attempts.
// The failures here are real: queries through Drizzle on a pool whose server refuses the connection.
// Also: once the dependency is back, an ordinary error still counts and dead-letters after exactly 5.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { handleOnce } from "../../src/inbox.js";
import { emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { capturingLogger, countRows, createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t10";
const SERVICE = "b1t10";
const QUEUE = `${SERVICE}.events`;
const DLQ = `${QUEUE}.dlq`;
const OUTAGE = "b1t10.outage";
const OUTAGE_THEN_BUG = "b1t10.outage-then-bug";
const INFRA_FAILURES = 6;

let deps: BusDeps;
let admin: BrokerAdmin;
const captured = capturingLogger();
// Nothing listens on port 1: every query is refused, as when PostgreSQL is down.
const deadPool = new pg.Pool({ connectionString: "postgres://ph_dev:none@127.0.0.1:1/none", connectionTimeoutMillis: 3_000, max: 1 });
deadPool.on("error", () => undefined);
const deadDb = drizzle(deadPool);
const calls = new Map<string, number>();

const linesFor = (id: string) => captured.lines.filter((l) => l.msg === "message handled" && l.eventId === id);

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  await admin.remove(QUEUE);
  await admin.remove(DLQ);
  deps = createTestDeps({ schema: SCHEMA, serviceName: SERVICE, retryTestTier: true, logger: captured.logger });
  subscribeEvents(deps, [{ type: OUTAGE, versions: [1] }, { type: OUTAGE_THEN_BUG, versions: [1] }], async (env) => {
    const n = (calls.get(env.id) ?? 0) + 1;
    calls.set(env.id, n);
    if (n <= INFRA_FAILURES) {
      await deadDb.execute(sql`select 1`);
    }
    if (env.type === OUTAGE_THEN_BUG) throw new Error("seat map is inconsistent");
    await handleOnce(deps.db, `${SERVICE}.effects`, env, async (tx) => {
      await tx.execute(sql`insert into b1_effects (event_id, note) values (${env.id}, 'applied')`);
    });
  });
  await waitFor("consumer on the queue", async () => ((await admin.queue(QUEUE))?.consumerCount ?? 0) >= 1, 15_000);
  startRelay(deps);
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await deadPool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

describe("infrastructure failures", () => {
  it("puts the message back without counting an attempt, then applies it once the database answers", async () => {
    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, OUTAGE, 1, "C0000001", { n: 1 }, { id }));
    await waitFor("applied after the outage", async () => linesFor(id).some((l) => l.outcome === "applied"), 60_000, 200);

    // More failures than the 5 attempts a message has, and still no dead letter.
    expect(calls.get(id)).toBe(INFRA_FAILURES + 1);
    const outcomes = linesFor(id).map((l) => l.outcome);
    expect(outcomes).toEqual([...Array<string>(INFRA_FAILURES).fill("infra-retry"), "applied"]);
    // Every try was attempt 1: the header never moved.
    expect(linesFor(id).every((l) => l.attempt === 1)).toBe(true);
    // The driver error, not Drizzle's message (which would carry the query parameters).
    expect(String(linesFor(id)[0]?.reason)).toMatch(/^database query failed: .*(ECONNREFUSED|connect)/i);
    expect(String(linesFor(id)[0]?.reason)).not.toContain("params");
    expect(await countRows(deps.pool, "select count(*) as n from b1_effects where event_id = $1", [id])).toBe(1);
    expect((await admin.queue(DLQ))?.messageCount).toBe(0);
  }, 90_000);

  it("still counts an ordinary error after the outage and dead-letters after exactly 5 attempts", async () => {
    const id = newId();
    await deps.db.transaction(async (tx) => emit(tx, OUTAGE_THEN_BUG, 1, "C0000002", { n: 2 }, { id }));
    let dead: Awaited<ReturnType<BrokerAdmin["getAll"]>> = [];
    await waitFor("dead letter", async () => {
      dead = [...dead, ...(await admin.getAll(DLQ))];
      return dead.some((m) => m.properties.messageId === id);
    }, 90_000, 250);
    // The DLQ copy is published before the alert row is written and the delivery is logged, so the
    // dead-letter log line can trail the DLQ message: wait for it rather than read the lines at once.
    await waitFor("dead-letter line", async () => linesFor(id).some((l) => l.outcome === "dead-letter"), 15_000, 100);
    const msg = dead.find((m) => m.properties.messageId === id);
    expect(msg?.properties.headers?.["x-attempts"]).toBe(5);
    expect(msg?.properties.headers?.["x-error"]).toBe("seat map is inconsistent");
    expect(calls.get(id)).toBe(INFRA_FAILURES + 5);
    const outcomes = linesFor(id).map((l) => l.outcome);
    expect(outcomes.filter((o) => o === "infra-retry")).toHaveLength(INFRA_FAILURES);
    expect(outcomes.filter((o) => o === "retry")).toHaveLength(4);
    expect(outcomes.at(-1)).toBe("dead-letter");
  }, 120_000);
});

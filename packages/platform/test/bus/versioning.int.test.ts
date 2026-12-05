// Test 8: the same fact emitted as v1 and v2 with one id is applied once by a consumer bound to both,
// and a v1 envelope is upcast to the v2 shape. A consumer bound to v1 only never sees v2.
import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineEvent, registerUpcaster, upcast, type Envelope } from "@ph/contracts";
import { closeBus } from "../../src/bus/connection.js";
import type { BusDeps } from "../../src/bus/deps.js";
import { subscribeEvents } from "../../src/consume.js";
import { handleOnce } from "../../src/inbox.js";
import { configureOutbox, emit } from "../../src/outbox.js";
import { startRelay } from "../../src/relay.js";
import { createTestDeps, dropSchema, newId, openAdmin, resetSchema, waitFor, type BrokerAdmin } from "./helpers.js";

const SCHEMA = "b1t8";
const NEW_SERVICE = "b1t8";
const OLD_SERVICE = "b1t8old";
const TYPE = "b1t8.card";

const V1 = z.object({ cardId: z.string(), holder: z.string(), seatNo: z.number().int() });
const V2 = z.object({ card: z.object({ id: z.string() }), holder: z.object({ name: z.string() }), seat: z.object({ no: z.number().int() }) });
type V1Payload = z.infer<typeof V1>;
type V2Payload = z.infer<typeof V2>;
defineEvent(TYPE, 1, V1);
defineEvent(TYPE, 2, V2);
registerUpcaster<V1Payload>(TYPE, 1, (p): V2Payload => ({ card: { id: p.cardId }, holder: { name: p.holder }, seat: { no: p.seatNo } }));

let deps: BusDeps;
let oldDeps: BusDeps;
let admin: BrokerAdmin;

beforeAll(async () => {
  await resetSchema(SCHEMA);
  admin = await openAdmin();
  for (const q of [`${NEW_SERVICE}.events`, `${OLD_SERVICE}.events`]) {
    await admin.remove(q);
    await admin.remove(`${q}.dlq`);
  }
  deps = createTestDeps({ schema: SCHEMA, serviceName: NEW_SERVICE });
  oldDeps = createTestDeps({ schema: SCHEMA, serviceName: OLD_SERVICE });
});

afterAll(async () => {
  await closeBus();
  await deps.pool.end();
  await oldDeps.pool.end();
  await admin.close();
  await dropSchema(SCHEMA);
});

function envelopeV1(id: string): Envelope {
  return {
    id,
    type: TYPE,
    version: 1,
    occurredAt: "2026-12-20T04:30:00.000Z",
    producer: "admitcard",
    traceId: "trace-1",
    subject: "C0000001",
    payload: { cardId: "card-1", holder: "Test Candidate", seatNo: 12 },
  };
}

describe("event versions", () => {
  it("upcasts v1 to the v2 shape and keeps the fact id", () => {
    const id = newId();
    const up = upcast<V2Payload>(envelopeV1(id), 2);
    expect(up).toMatchObject({ id, version: 2, traceId: "trace-1", subject: "C0000001" });
    expect(up.payload).toEqual({ card: { id: "card-1" }, holder: { name: "Test Candidate" }, seat: { no: 12 } });
    expect(() => upcast({ ...envelopeV1(id), version: 2 }, 1)).toThrow("down to v1");
    expect(() => upcast(envelopeV1(id), 3)).toThrow("no upcaster");
  });

  it("applies the fact once when both versions arrive, and the v1-only consumer sees v1 only", async () => {
    const newSide: { version: number; result: string }[] = [];
    const oldSide: number[] = [];
    subscribeEvents(deps, [{ type: TYPE, versions: [1, 2] }], async (env) => {
      const current = env.version === 2 ? (env as Envelope<V2Payload>) : upcast<V2Payload>(env, 2);
      const result = await handleOnce(deps.db, `${NEW_SERVICE}.cards`, current, async (tx) => {
        await tx.execute(sql`insert into b1_effects (event_id, note) values (${current.id}, ${JSON.stringify(current.payload)})`);
      });
      newSide.push({ version: env.version, result });
    });
    subscribeEvents(oldDeps, [{ type: TYPE, versions: [1] }], async (env) => {
      oldSide.push(env.version);
    });
    await waitFor("both consumers subscribed", async () => {
      const a = await admin.queue(`${NEW_SERVICE}.events`);
      const b = await admin.queue(`${OLD_SERVICE}.events`);
      return (a?.consumerCount ?? 0) >= 1 && (b?.consumerCount ?? 0) >= 1;
    }, 15_000);
    configureOutbox(deps);
    startRelay(deps);

    const id = newId();
    await deps.db.transaction(async (tx) => {
      await emit(tx, TYPE, 1, "C0000001", { cardId: "card-1", holder: "Test Candidate", seatNo: 12 }, { id });
      await emit(tx, TYPE, 2, "C0000001", { card: { id: "card-1" }, holder: { name: "Test Candidate" }, seat: { no: 12 } }, { id });
    });
    await waitFor("both versions delivered to the new consumer", async () => newSide.length >= 2, 15_000);
    await waitFor("v1 delivered to the old consumer", async () => oldSide.length >= 1, 15_000);
    await sleep(1_000);

    expect(newSide.map((s) => s.result).sort()).toEqual(["applied", "duplicate"]);
    expect(newSide.map((s) => s.version).sort()).toEqual([1, 2]);
    expect(oldSide).toEqual([1]);
    const effects = await deps.pool.query<{ note: string }>("select note from b1_effects where event_id = $1", [id]);
    expect(effects.rows).toHaveLength(1);
    expect(JSON.parse(effects.rows[0]?.note ?? "null")).toEqual({ card: { id: "card-1" }, holder: { name: "Test Candidate" }, seat: { no: 12 } });
  }, 40_000);

  it("refuses to emit a payload that does not match its registered schema", async () => {
    configureOutbox(deps);
    await expect(deps.db.transaction(async (tx) => emit(tx, TYPE, 2, "C0000001", { cardId: "flat" }))).rejects.toThrow("invalid payload");
  });
});

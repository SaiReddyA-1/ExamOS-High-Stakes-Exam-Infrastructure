import { describe, expect, it } from "vitest";
import {
  EVENT_CATALOGUE,
  EVENT_SUBSCRIPTIONS,
  JOB_QUEUES,
  SERVICE_NAMES,
  consumedQueuesOf,
  declaredTopology,
  eventRoutingKeysFor,
  getSchema,
  routingKeyFor,
} from "../src/index.js";

describe("declared broker topology", () => {
  it("binds only registered event types and versions", () => {
    for (const [service, bindings] of Object.entries(EVENT_SUBSCRIPTIONS)) {
      for (const b of bindings ?? []) {
        for (const v of b.versions) expect(getSchema(b.type, v), `${service} ${b.type} v${v}`).toBeDefined();
      }
    }
  });

  it("gives every catalogued event version at least one consumer queue", () => {
    const bound = new Set(declaredTopology().bindings.filter((b) => b.exchange === "ph.events").map((b) => b.routingKey));
    for (const e of EVENT_CATALOGUE) expect(bound.has(routingKeyFor(e.type, e.version)), `${e.type} v${e.version}`).toBe(true);
  });

  it("matches the queue table in the contracts (ports, names, environment)", () => {
    expect(Object.fromEntries(SERVICE_NAMES.map((s) => [s, consumedQueuesOf(s)]))).toEqual({
      registration: ["registration.events"],
      payments: ["payments.events"],
      allocation: ["allocation.events", "allocation.jobs"],
      admitcard: ["admitcard.events", "admitcard.generate"],
      scanning: ["scanning.ingest"],
      scoring: ["scoring.events", "scoring.jobs"],
      lookup: ["lookup.events"],
      notifications: ["notifications.events", "notify.sms", "notify.whatsapp", "notify.webhook"],
    });
  });

  it("declares every queue with a dead-letter queue and every bound queue exists", () => {
    const t = declaredTopology();
    const names = new Set(t.queues.map((q) => q.name));
    for (const q of [...JOB_QUEUES, ...SERVICE_NAMES.filter((s) => s !== "scanning").map((s) => `${s}.events`)]) {
      expect(names.has(q), q).toBe(true);
      expect(names.has(`${q}.dlq`), `${q}.dlq`).toBe(true);
    }
    for (const b of t.bindings) expect(names.has(b.queue), b.queue).toBe(true);
    expect(names.size).toBe(t.queues.length);
  });

  it("keeps priorities on the job queues that need them and none elsewhere", () => {
    const args = Object.fromEntries(declaredTopology().queues.map((q) => [q.name, q.arguments]));
    expect(args["admitcard.generate"]).toEqual({ "x-max-priority": 10 });
    expect(args["allocation.jobs"]).toEqual({});
    expect(args["lookup.events"]).toEqual({});
  });

  it("has no routing keys for a service outside the table", () => {
    expect(eventRoutingKeysFor("b1t3")).toEqual([]);
    expect(consumedQueuesOf("b1t3")).toEqual([]);
  });
});

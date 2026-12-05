import { describe, expect, it } from "vitest";
import {
  CRITICAL_LANES,
  EVENT_CATALOGUE,
  EVENT_SUBSCRIPTIONS,
  JOB_QUEUES,
  SERVICE_NAMES,
  consumedQueuesOf,
  declaredTopology,
  eventLanesOf,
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
      lookup: ["lookup.events", "lookup.critical"],
      notifications: ["notifications.events", "notify.sms", "notify.whatsapp", "notify.webhook"],
    });
  });

  it("declares every queue with a dead-letter queue and every bound queue exists", () => {
    const t = declaredTopology();
    const names = new Set(t.queues.map((q) => q.name));
    for (const q of [...JOB_QUEUES, ...SERVICE_NAMES.filter((s) => s !== "scanning").map((s) => `${s}.events`), "lookup.critical"]) {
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

  it("binds the fast-lane types to lookup.critical only, and keeps them in lookup's row", () => {
    const fast = ["result.revision.approved.v1", "admitcard.invalidated.v1", "centre.cancelled.v1", "selection.changed.v1"];
    expect([...(CRITICAL_LANES.lookup ?? [])].sort()).toEqual([...fast].sort());
    const bindings = declaredTopology().bindings.filter((b) => b.exchange === "ph.events");
    const keysOf = (queue: string) => bindings.filter((b) => b.queue === queue).map((b) => b.routingKey);
    expect(keysOf("lookup.critical").sort()).toEqual([...fast].sort());
    for (const key of fast) {
      expect(keysOf("lookup.events"), key).not.toContain(key);
      expect(eventRoutingKeysFor("lookup"), key).toContain(key);
    }
    expect(keysOf("lookup.events")).toContain("seat.assigned.v1");
    expect(keysOf("lookup.events")).toContain("notification.delivered.v1");
    // Other consumers of the same types keep them on their own events queue.
    expect(keysOf("notifications.events")).toContain("result.revision.approved.v1");
    expect(eventLanesOf("lookup").map((l) => l.queue)).toEqual(["lookup.events", "lookup.critical"]);
    expect(eventLanesOf("scoring").map((l) => l.queue)).toEqual(["scoring.events"]);
  });

  it("unbinds what earlier tables bound and nothing the current table binds", () => {
    const t = declaredTopology();
    const current = new Set(t.bindings.map((b) => `${b.queue} ${b.exchange} ${b.routingKey}`));
    for (const r of t.retiredBindings) expect(current.has(`${r.queue} ${r.exchange} ${r.routingKey}`), r.routingKey).toBe(false);
    expect(t.retiredBindings).toContainEqual({ queue: "notifications.events", exchange: "ph.events", routingKey: "admitcard.issued.v2" });
    expect(t.retiredBindings).toContainEqual({ queue: "lookup.events", exchange: "ph.events", routingKey: "admitcard.invalidated.v1" });
  });

  it("keeps notifications on admitcard.issued v1 while lookup reads both versions", () => {
    expect(eventRoutingKeysFor("notifications").filter((k) => k.startsWith("admitcard.issued"))).toEqual(["admitcard.issued.v1"]);
    expect(eventRoutingKeysFor("lookup").filter((k) => k.startsWith("admitcard.issued"))).toEqual(["admitcard.issued.v1", "admitcard.issued.v2"]);
  });

  it("delivers intake.closed v1 to scoring", () => {
    expect(eventRoutingKeysFor("scoring")).toContain("intake.closed.v1");
  });
});

import { routingKeyFor } from "./envelope.js";
import { EVENTS_EXCHANGE, JOBS_EXCHANGE, JOB_QUEUES, QUEUE_MAX_PRIORITY, WAIT_TIERS, dlqFor, eventsQueueFor, type QueueName, type ServiceName } from "./queues.js";

/**
 * The broker topology, declared up front (PLAN E.1 and E.2). Every process asserts all of it on every
 * (re)connect, before it publishes or consumes, so an event can never reach `ph.events` while the
 * queue of one of its consumers is missing (a topic exchange drops a message no queue is bound for).
 * A service that consumes a new event type or version adds it here first; `subscribeEvents` refuses
 * a binding for a listed service that this table does not have.
 */

export interface EventBinding {
  type: string;
  versions: number[];
}

const v1 = (type: string): EventBinding => ({ type, versions: [1] });

/** Events each service consumes on its `<service>.events` queue. Scanning consumes no events. */
export const EVENT_SUBSCRIPTIONS: Readonly<Partial<Record<ServiceName, readonly EventBinding[]>>> = {
  registration: [v1("fee.paid")],
  payments: [v1("application.submitted"), v1("objection.created"), v1("objection.resolved")],
  allocation: [v1("application.confirmed")],
  admitcard: [v1("application.confirmed"), v1("photo.updated"), v1("seat.assigned")],
  scoring: [
    v1("application.confirmed"),
    v1("objection.fee.paid"),
    v1("refund.completed"),
    v1("sheet.read"),
    v1("sheet.review.required"),
    v1("sheet.review.resolved"),
    v1("sheet.quarantined"),
    v1("sheet.flagged"),
    v1("intake.closed"),
    v1("rescore.completed"),
  ],
  lookup: [
    v1("application.confirmed"),
    v1("photo.updated"),
    v1("fee.paid"),
    v1("refund.completed"),
    v1("allocation.completed"),
    v1("seat.assigned"),
    v1("centre.cancelled"),
    v1("admitcard.run.started"),
    // Both versions during the scenario 17 migration; the fact id makes the second copy a duplicate.
    { type: "admitcard.issued", versions: [1, 2] },
    v1("admitcard.invalidated"),
    v1("sheet.received"),
    v1("sheet.read"),
    v1("sheet.review.required"),
    v1("sheet.review.resolved"),
    v1("sheet.quarantined"),
    v1("sheet.flagged"),
    v1("key.published"),
    v1("objection.resolved"),
    v1("result.revision.approved"),
    v1("selection.changed"),
    v1("notification.delivered"),
    v1("ops.alert"),
  ],
  // admitcard.issued v1 only: notifications stays on v1 through the scenario 17 migration (lookup reads both).
  notifications: [
    v1("application.confirmed"),
    v1("admitcard.issued"),
    v1("result.revision.approved"),
    v1("selection.changed"),
  ],
};

/**
 * Fast lanes (audit G1): event types a service consumes on a second queue, `<service>.critical`, so they
 * never wait behind a bulk backlog on its events queue (9 lakh `seat.assigned` or `notification.delivered`).
 * A replaced QR code must turn invalid, and an approved revision must load before its publish minute, however
 * long the bulk queue is. These types stay in the service's EVENT_SUBSCRIPTIONS row (that row is what
 * `subscribeEvents` checks); they are bound only to the critical queue and removed from the events queue.
 */
export const CRITICAL_LANES: Readonly<Partial<Record<ServiceName, readonly string[]>>> = {
  lookup: ["result.revision.approved.v1", "admitcard.invalidated.v1", "centre.cancelled.v1", "selection.changed.v1"],
};

export function criticalQueueFor(serviceName: string): string {
  return `${serviceName}.critical`;
}

/** Job queues each service's processes consume (api or worker containers of that service). */
export const JOB_CONSUMERS: Readonly<Partial<Record<ServiceName, readonly QueueName[]>>> = {
  allocation: ["allocation.jobs"],
  admitcard: ["admitcard.generate"],
  scanning: ["scanning.ingest"],
  scoring: ["scoring.jobs"],
  notifications: ["notify.sms", "notify.whatsapp", "notify.webhook"],
};

/** Routing keys (`<type>.v<n>`) a service's events queue is bound to; empty for a service not listed. */
export function eventRoutingKeysFor(service: string): string[] {
  const bindings = EVENT_SUBSCRIPTIONS[service as ServiceName] ?? [];
  return bindings.flatMap((b) => b.versions.map((version) => routingKeyFor(b.type, version)));
}

/** True when the service has a row in EVENT_SUBSCRIPTIONS (its bindings are fixed here, not by the caller). */
export function hasDeclaredSubscriptions(service: string): boolean {
  return EVENT_SUBSCRIPTIONS[service as ServiceName] !== undefined;
}

export interface EventLane {
  queue: string;
  routingKeys: string[];
}

/**
 * The events queues of a service and the routing keys bound to each: `<service>.events` with every key not
 * in a fast lane, then `<service>.critical` when the service has one. Empty for a service not listed.
 */
export function eventLanesOf(service: string): EventLane[] {
  if (!hasDeclaredSubscriptions(service)) return [];
  const critical = new Set(CRITICAL_LANES[service as ServiceName] ?? []);
  const all = eventRoutingKeysFor(service);
  const lanes: EventLane[] = [{ queue: eventsQueueFor(service), routingKeys: all.filter((key) => !critical.has(key)) }];
  if (critical.size > 0) lanes.push({ queue: criticalQueueFor(service), routingKeys: all.filter((key) => critical.has(key)) });
  return lanes;
}

/** Queues a service consumes: its events queues (if it consumes events), then its job queues. */
export function consumedQueuesOf(service: string): string[] {
  return [...eventLanesOf(service).map((lane) => lane.queue), ...(JOB_CONSUMERS[service as ServiceName] ?? [])];
}

export interface TopologyQueue {
  name: string;
  arguments: Record<string, unknown>;
}

export interface TopologyBinding {
  queue: string;
  exchange: string;
  routingKey: string;
}

export interface Topology {
  exchanges: { name: string; type: "topic" | "direct" | "fanout" }[];
  queues: TopologyQueue[];
  bindings: TopologyBinding[];
  /** Bindings an earlier version declared. Asserting never removes a binding, so these are unbound explicitly. */
  retiredBindings: TopologyBinding[];
}

/**
 * Bindings removed from the table after brokers already had them (durable vhosts keep them). Kept in the
 * list for good: unbinding is idempotent and cheap. The fast-lane types left `lookup.events` (audit G1)
 * and notifications stopped reading `admitcard.issued` v2 (audit I3, scenario 17 expects no dead letters).
 */
const RETIRED_BINDINGS: readonly { queue: string; routingKey: string }[] = [
  ...(CRITICAL_LANES.lookup ?? []).map((routingKey) => ({ queue: "lookup.events", routingKey })),
  { queue: "notifications.events", routingKey: "admitcard.issued.v2" },
];

/** Every exchange, queue (with its fixed arguments) and binding. All durable. */
export function declaredTopology(): Topology {
  const exchanges: Topology["exchanges"] = [
    { name: EVENTS_EXCHANGE, type: "topic" },
    { name: JOBS_EXCHANGE, type: "direct" },
    ...WAIT_TIERS.map((t) => ({ name: t.name, type: "fanout" as const })),
  ];
  const queues: TopologyQueue[] = [];
  const bindings: TopologyBinding[] = [];
  for (const tier of WAIT_TIERS) {
    queues.push({ name: tier.name, arguments: { "x-message-ttl": tier.ttlMs, "x-dead-letter-exchange": "" } });
    bindings.push({ queue: tier.name, exchange: tier.name, routingKey: "" });
  }
  for (const queue of JOB_QUEUES) {
    const maxPriority = QUEUE_MAX_PRIORITY[queue];
    queues.push({ name: queue, arguments: maxPriority === undefined ? {} : { "x-max-priority": maxPriority } }, { name: dlqFor(queue), arguments: {} });
    bindings.push({ queue, exchange: JOBS_EXCHANGE, routingKey: queue });
  }
  for (const service of Object.keys(EVENT_SUBSCRIPTIONS)) {
    for (const lane of eventLanesOf(service)) {
      queues.push({ name: lane.queue, arguments: {} }, { name: dlqFor(lane.queue), arguments: {} });
      for (const routingKey of lane.routingKeys) {
        bindings.push({ queue: lane.queue, exchange: EVENTS_EXCHANGE, routingKey });
      }
    }
  }
  const retiredBindings = RETIRED_BINDINGS.map((b) => ({ queue: b.queue, exchange: EVENTS_EXCHANGE, routingKey: b.routingKey }));
  return { exchanges, queues, bindings, retiredBindings };
}

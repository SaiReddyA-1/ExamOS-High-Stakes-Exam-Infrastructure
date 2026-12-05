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
  notifications: [
    v1("application.confirmed"),
    { type: "admitcard.issued", versions: [1, 2] },
    v1("result.revision.approved"),
    v1("selection.changed"),
  ],
};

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

/** Queues a service consumes: its events queue (if it consumes events), then its job queues. */
export function consumedQueuesOf(service: string): string[] {
  const events = hasDeclaredSubscriptions(service) ? [eventsQueueFor(service)] : [];
  return [...events, ...(JOB_CONSUMERS[service as ServiceName] ?? [])];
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
}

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
    const queue = eventsQueueFor(service);
    queues.push({ name: queue, arguments: {} }, { name: dlqFor(queue), arguments: {} });
    for (const routingKey of eventRoutingKeysFor(service)) {
      bindings.push({ queue, exchange: EVENTS_EXCHANGE, routingKey });
    }
  }
  return { exchanges, queues, bindings };
}

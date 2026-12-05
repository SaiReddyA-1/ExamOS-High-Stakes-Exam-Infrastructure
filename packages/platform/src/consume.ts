import { randomUUID } from "node:crypto";
import type { ConfirmChannel, ConsumeMessage, Options } from "amqplib";
import {
  DEFAULT_MAX_ATTEMPTS,
  dlqFor,
  envelopeSchema,
  eventsQueueFor,
  eventRoutingKeysFor,
  getSchema,
  hasDeclaredSubscriptions,
  routingKeyFor,
  waitTierFor,
  type Envelope,
  type QueueName,
} from "@ph/contracts";
import { createManagedChannel, onBusClose } from "./bus/connection.js";
import type { BusDeps } from "./bus/deps.js";
import { assertDeclaredTopology, assertEventsQueue } from "./bus/topology.js";
import { PermanentError } from "./errors.js";
import { configureOutbox, emit } from "./outbox.js";

const EVENTS_PREFETCH = 20;
const MAX_ERROR_HEADER = 1_000;

type Handler = (env: Envelope) => Promise<void>;

const consumedQueues = new Set<string>();

interface ConsumerSpec {
  queue: string;
  prefetch: number;
  maxAttempts: number;
  declareQueue: (channel: ConfirmChannel) => Promise<void>;
}

type Parsed = { ok: true; env: Envelope } | { ok: false; error: string };

function reasonOf(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_HEADER);
}

/**
 * Failed attempts so far, from our own header. A process killed mid-handler is redelivered by the
 * broker without this header moving; a Redis counter by message id would close that gap and is
 * deferred (known limit, stated in the solution document).
 */
function attemptsSoFar(msg: ConsumeMessage): number {
  const value: unknown = msg.properties.headers?.["x-attempts"];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

/** Envelope first, then the payload against the schema registered for that type and version. */
function parseDelivery(msg: ConsumeMessage): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(msg.content.toString("utf8"));
  } catch {
    return { ok: false, error: "message body is not JSON" };
  }
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false, error: `invalid envelope: ${env.error.message}` };
  const schema = getSchema(env.data.type, env.data.version);
  if (!schema) return { ok: true, env: env.data };
  const payload = schema.safeParse(env.data.payload);
  if (!payload.success) return { ok: false, error: `invalid payload: ${payload.error.message}` };
  return { ok: true, env: { ...env.data, payload: payload.data } };
}

/** Publishes on the consumer's own confirm channel and waits for the confirm. */
function publishOn(channel: ConfirmChannel, exchange: string, routingKey: string, msg: ConsumeMessage, headers: Record<string, unknown>): Promise<void> {
  const kept = Object.fromEntries(Object.entries(msg.properties.headers ?? {}).filter(([key]) => !key.startsWith("x-death") && !key.startsWith("x-first-death") && !key.startsWith("x-last-death")));
  const options: Options.Publish = {
    persistent: true,
    contentType: msg.properties.contentType ?? "application/json",
    headers: { ...kept, ...headers },
  };
  if (msg.properties.messageId) options.messageId = msg.properties.messageId;
  if (msg.properties.type) options.type = msg.properties.type;
  if (typeof msg.properties.priority === "number") options.priority = msg.properties.priority;
  return new Promise((resolve, reject) => {
    try {
      channel.publish(exchange, routingKey, msg.content, options, (err: unknown) => (err ? reject(err) : resolve()));
    } catch (err) {
      reject(err);
    }
  });
}

/** Acks on the channel the message arrived on. If that channel is gone the broker redelivers; nothing else to do. */
function safeAck(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage): void {
  try {
    channel.ack(msg);
  } catch (err) {
    deps.logger.warn({ reason: reasonOf(err) }, "ack failed, channel closed, the broker will redeliver");
  }
}

async function raiseDeadLetterAlert(deps: BusDeps, spec: ConsumerSpec, env: Envelope | null, error: string, attempts: number): Promise<void> {
  try {
    await deps.db.transaction(async (tx) => {
      await emit(tx, "ops.alert", 1, env?.subject ?? spec.queue, {
        code: "DEAD_LETTER",
        severity: "warning",
        message: "message moved to the dead-letter queue",
        context: { queue: spec.queue, dlq: dlqFor(spec.queue), eventId: env?.id ?? null, type: env?.type ?? null, attempts, error },
      });
    });
  } catch (err) {
    // The dead-letter copy is the durable record and stays visible in /ops/queues.
    deps.logger.error({ queue: spec.queue, reason: reasonOf(err) }, "dead-letter alert could not be written");
  }
}

/** Dead-letter copy (confirmed), then the alert row, then the ack. */
async function deadLetter(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope | null, error: string, attempts: number): Promise<void> {
  await publishOn(channel, "", dlqFor(spec.queue), msg, {
    "x-error": error,
    "x-attempts": attempts,
    "x-original-queue": spec.queue,
  });
  deps.logger.warn({ queue: spec.queue, eventId: env?.id, attempts }, "message dead-lettered");
  await raiseDeadLetterAlert(deps, spec, env, error, attempts);
  safeAck(deps, channel, msg);
}

/** Retry later: a copy with the attempt count goes to the wait tier (confirmed), then the original is acked. */
async function retryLater(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope, error: string, attempt: number): Promise<void> {
  const tier = waitTierFor(attempt, deps.retryTestTier ?? false);
  await publishOn(channel, tier, spec.queue, msg, { "x-attempts": attempt });
  deps.logger.warn({ queue: spec.queue, eventId: env.id, attempt, tier, reason: error }, "handler failed, retry scheduled");
  safeAck(deps, channel, msg);
}

async function onFailure(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope, err: unknown, attempt: number): Promise<void> {
  const error = reasonOf(err);
  if (err instanceof PermanentError || attempt >= spec.maxAttempts) {
    await deadLetter(deps, channel, msg, spec, env, error, attempt);
  } else {
    await retryLater(deps, channel, msg, spec, env, error, attempt);
  }
}

/**
 * The order is the whole point: the handler commits its transaction and returns, and only then is
 * the message acked. A crash before the commit redelivers a message whose effects never happened;
 * a crash after the commit and before the ack redelivers one the inbox (or the job's natural key)
 * turns into a no-op.
 */
async function onDelivery(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, handler: Handler): Promise<void> {
  const attempt = attemptsSoFar(msg) + 1;
  const parsed = parseDelivery(msg);
  if (!parsed.ok) {
    const headerTrace = msg.properties.headers?.["x-trace-id"];
    const traceId = typeof headerTrace === "string" && headerTrace.length > 0 ? headerTrace : randomUUID();
    await deps.withTrace(traceId, () => deadLetter(deps, channel, msg, spec, null, parsed.error, attempt));
    return;
  }
  const { env } = parsed;
  await deps.withTrace(env.traceId, async () => {
    try {
      await handler(env);
    } catch (err) {
      await onFailure(deps, channel, msg, spec, env, err, attempt);
      return;
    }
    await deps.crashPoint?.("consume.after-handler");
    safeAck(deps, channel, msg);
  });
}

/**
 * Two consumers on one queue in one process would split its messages between two handlers at
 * random, so a second call for the same queue is refused: subscribe once with every binding and
 * dispatch on `env.type` inside the handler.
 */
function claimQueue(queue: string): void {
  if (consumedQueues.has(queue)) {
    throw new Error(`queue ${queue} already has a consumer in this process; subscribe once with every binding`);
  }
  consumedQueues.add(queue);
  onBusClose(async () => {
    consumedQueues.delete(queue);
  });
}

function startConsumer(deps: BusDeps, spec: ConsumerSpec, handler: Handler): void {
  claimQueue(spec.queue);
  configureOutbox(deps);
  createManagedChannel(deps, `consumer:${spec.queue}`, async (channel) => {
    await assertDeclaredTopology(channel);
    await spec.declareQueue(channel);
    await channel.prefetch(spec.prefetch);
    await channel.consume(spec.queue, (msg) => {
      if (!msg) {
        // The broker cancelled the consumer (queue deleted). Closing the channel triggers the heal check.
        deps.logger.warn({ queue: spec.queue }, "consumer cancelled by the broker");
        channel.close().catch(() => undefined);
        return;
      }
      onDelivery(deps, channel, msg, spec, handler).catch((err: unknown) => {
        // Not acked: the message stays with the broker and comes back when this channel closes.
        deps.logger.error({ queue: spec.queue, reason: reasonOf(err) }, "message handling failed before ack");
      });
    });
  });
}

/**
 * A service listed in the declared topology (`EVENT_SUBSCRIPTIONS` in `@ph/contracts`) may only ask
 * for bindings that table has: the table is what every process asserts at boot, so a binding missing
 * from it would lose events published before this consumer first started.
 */
function checkDeclared(service: string, routingKeys: string[]): void {
  if (!hasDeclaredSubscriptions(service)) return;
  const declared = new Set(eventRoutingKeysFor(service));
  const missing = routingKeys.filter((key) => !declared.has(key));
  if (missing.length > 0) {
    throw new Error(`${service} subscribes to ${missing.join(", ")}, which EVENT_SUBSCRIPTIONS in @ph/contracts does not declare`);
  }
}

/**
 * Consumes this service's events queue (`<service>.events`). The queue carries every binding the
 * declared topology gives the service; a delivery of a type and version not in `bindings` is
 * dead-lettered with an alert (visible and requeueable), never acked silently. Call once per process
 * with every binding; the handler dispatches on `env.type`.
 */
export function subscribeEvents(
  deps: BusDeps,
  bindings: { type: string; versions: number[] }[],
  handler: (env: Envelope) => Promise<void>,
): void {
  const queue = eventsQueueFor(deps.serviceName);
  const routingKeys = bindings.flatMap((b) => b.versions.map((version) => routingKeyFor(b.type, version)));
  checkDeclared(deps.serviceName, routingKeys);
  const handled = new Set(routingKeys);
  const guarded = async (env: Envelope): Promise<void> => {
    const key = routingKeyFor(env.type, env.version);
    if (!handled.has(key)) throw new PermanentError(`no handler for ${key} in ${deps.serviceName}`);
    await handler(env);
  };
  startConsumer(
    deps,
    { queue, prefetch: EVENTS_PREFETCH, maxAttempts: DEFAULT_MAX_ATTEMPTS, declareQueue: (ch) => assertEventsQueue(ch, queue, routingKeys) },
    guarded,
  );
}

/** Consumes a work queue. Jobs are idempotent by natural key, so no inbox is involved. */
export function consumeJobs(
  deps: BusDeps,
  queue: QueueName,
  opts: { prefetch: number; maxAttempts?: number },
  handler: (env: Envelope) => Promise<void>,
): void {
  startConsumer(
    deps,
    { queue, prefetch: opts.prefetch, maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, declareQueue: async () => undefined },
    handler,
  );
}

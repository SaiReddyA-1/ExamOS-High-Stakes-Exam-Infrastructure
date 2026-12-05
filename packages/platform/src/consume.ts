import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConfirmChannel, ConsumeMessage, Options } from "amqplib";
import {
  DEFAULT_MAX_ATTEMPTS,
  JOB_SCHEMAS,
  dlqFor,
  eventLanesOf,
  eventsQueueFor,
  eventRoutingKeysFor,
  hasDeclaredSubscriptions,
  jobTypeFor,
  routingKeyFor,
  waitTierFor,
  type Envelope,
  type QueueName,
} from "@ph/contracts";
import { createManagedChannel, onBusClose } from "./bus/connection.js";
import type { BusDeps } from "./bus/deps.js";
import { isInfrastructureError } from "./bus/infra-errors.js";
import { acquireHandlerSlot } from "./bus/isolation.js";
import { runCountingInbox } from "./bus/message-context.js";
import { parseMessage, type JobContract, type Parsed } from "./bus/parse.js";
import { assertDeclaredTopology, assertEventsQueue } from "./bus/topology.js";
import { PermanentError } from "./errors.js";
import { configureOutbox, emit } from "./outbox.js";

const DEFAULT_EVENTS_PREFETCH = 4;
const MAX_ERROR_HEADER = 1_000;

type Handler = (env: Envelope) => Promise<void>;

const consumedQueues = new Set<string>();

interface ConsumerSpec {
  queue: string;
  prefetch: number;
  maxAttempts: number;
  declareQueue: (channel: ConfirmChannel) => Promise<void>;
  /** Job queues only: the envelope type and payload schema the queue accepts. Events use the registry. */
  job?: JobContract;
}

/** What happened to one delivery; one log line per delivery carries it. */
type Outcome = "applied" | "duplicate" | "retry" | "dead-letter" | "infra-retry" | "redelivered" | "requeued";

interface Report {
  outcome: Outcome;
  attempt: number;
  reason?: string;
}

/**
 * The reason that goes into the log line and the x-error header. Drizzle's query errors put the query
 * parameters (names, phones, dates of birth) in their message, so for those only the underlying driver
 * error is kept; any "params:" tail is cut in every case.
 */
export function reasonOf(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err);
  const cause: unknown = err instanceof Error ? err.cause : undefined;
  if (message.startsWith("Failed query:")) {
    message = `database query failed: ${cause instanceof Error ? cause.message : "no driver error"}`;
  }
  const params = message.indexOf("\nparams:");
  return (params >= 0 ? message.slice(0, params) : message).slice(0, MAX_ERROR_HEADER);
}

function intHeader(msg: ConsumeMessage, name: string): number {
  const value: unknown = msg.properties.headers?.[name];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

/** Attempts used so far, from our own header: failed handler runs plus counted crash redeliveries. */
const attemptsSoFar = (msg: ConsumeMessage): number => intHeader(msg, "x-attempts");

function headerTraceId(msg: ConsumeMessage): string {
  const value: unknown = msg.properties.headers?.["x-trace-id"];
  return typeof value === "string" && value.length > 0 ? value : randomUUID();
}

/** The in-flight mark of a message: its queue and fact id (copies keep the id). */
const markOf = (spec: ConsumerSpec, env: Envelope): string => `${spec.queue}:${env.id}`;

function pauseMs(deps: BusDeps): number {
  const [min, max] = deps.infraRetryPauseMs ?? (deps.retryTestTier ? [100, 300] : [1_000, 5_000]);
  return min + Math.floor(Math.random() * (max - min + 1));
}

/** Publishes a copy on the consumer's own confirm channel and waits for the confirm. */
function publishOn(channel: ConfirmChannel, exchange: string, routingKey: string, msg: ConsumeMessage, headers: Record<string, unknown>): Promise<void> {
  // x-suspect marks only the copy countRedelivery makes; every other copy starts unsuspected.
  const dropped = (key: string): boolean => key === "x-suspect" || key.startsWith("x-death") || key.startsWith("x-first-death") || key.startsWith("x-last-death");
  const kept = Object.fromEntries(Object.entries(msg.properties.headers ?? {}).filter(([key]) => !dropped(key)));
  const options: Options.Publish = {
    persistent: true,
    contentType: msg.properties.contentType ?? "application/json",
    headers: { ...kept, ...headers },
  };
  if (msg.properties.messageId) options.messageId = msg.properties.messageId;
  if (msg.properties.type) options.type = msg.properties.type;
  if (typeof msg.properties.timestamp === "number") options.timestamp = msg.properties.timestamp;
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
async function deadLetter(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope | null, error: string, attempts: number, report: Report): Promise<void> {
  Object.assign(report, { outcome: "dead-letter", attempt: attempts, reason: error });
  await publishOn(channel, "", dlqFor(spec.queue), msg, {
    "x-error": error,
    "x-attempts": attempts,
    "x-original-queue": spec.queue,
  });
  await raiseDeadLetterAlert(deps, spec, env, error, attempts);
  safeAck(deps, channel, msg);
}

/**
 * A handler failed. Infrastructure down (audit E4): wait 1 to 5 s (holding the prefetch slot slows the
 * consumer down while the dependency is away), put a copy back on the queue with the attempt count
 * unchanged, ack. Otherwise the attempt counts: a copy goes to the wait tier, or to the dead-letter queue
 * after the last attempt or on a PermanentError.
 */
async function onFailure(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope, err: unknown, report: Report): Promise<void> {
  const error = reasonOf(err);
  const prior = attemptsSoFar(msg);
  if (isInfrastructureError(err)) {
    Object.assign(report, { outcome: "infra-retry", attempt: prior + 1, reason: error });
    await sleep(pauseMs(deps));
    await publishOn(channel, "", spec.queue, msg, { "x-attempts": prior, "x-infra-retries": intHeader(msg, "x-infra-retries") + 1 });
    safeAck(deps, channel, msg);
    return;
  }
  const attempt = prior + 1;
  if (err instanceof PermanentError || attempt >= spec.maxAttempts) {
    await deadLetter(deps, channel, msg, spec, env, error, attempt, report);
    return;
  }
  Object.assign(report, { outcome: "retry", attempt, reason: error });
  await publishOn(channel, waitTierFor(attempt, deps.retryTestTier ?? false), spec.queue, msg, { "x-attempts": attempt });
  safeAck(deps, channel, msg);
}

/**
 * The broker redelivered a message a handler was running on: its process died (a poison message that
 * kills the process, an OOM, a crash point) or its channel closed. The headers of this delivery cannot be
 * changed, so a copy with x-attempts + 1 goes back on the queue and this delivery is acked; after the last
 * attempt it goes to the dead-letter queue instead (audit C5). The copy is marked x-suspect and runs
 * alone in its process (bus/isolation.ts), so a neighbour that merely ran beside a poison message is
 * counted once and then succeeds, while the poison message keeps being counted until it is dead-lettered.
 */
async function countRedelivery(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope, report: Report): Promise<void> {
  const attempt = attemptsSoFar(msg) + 1;
  if (attempt >= spec.maxAttempts) {
    const error = `redelivered ${attempt} times while a handler was running: the consumer died or its channel closed`;
    await deadLetter(deps, channel, msg, spec, env, error, attempt, report);
    return;
  }
  Object.assign(report, { outcome: "redelivered", attempt });
  await publishOn(channel, "", spec.queue, msg, { "x-attempts": attempt, "x-suspect": 1 });
  safeAck(deps, channel, msg);
}

/** True when this delivery is a redelivery of a message whose handler had started (see InflightMarks). */
async function crashedBefore(deps: BusDeps, msg: ConsumeMessage, mark: string): Promise<boolean> {
  if (!msg.fields.redelivered) return false;
  return deps.inflight ? deps.inflight.started(mark) : true;
}

/**
 * The order is the whole point: the handler commits its transaction and returns, and only then is the
 * message acked. A crash before the commit redelivers a message whose effects never happened; a crash after
 * the commit and before the ack redelivers one the inbox (or the job's natural key) turns into a no-op.
 * If anything here throws, the caller nacks and the in-flight mark stays set.
 */
async function settle(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, parsed: Parsed, handler: Handler, report: Report): Promise<void> {
  if (!parsed.ok) {
    await deadLetter(deps, channel, msg, spec, null, parsed.error, attemptsSoFar(msg) + 1, report);
    return;
  }
  const { env } = parsed;
  const mark = markOf(spec, env);
  if (await crashedBefore(deps, msg, mark)) {
    // Clear the mark before the copy exists: the copy has the same id and sets the mark itself when it starts.
    await deps.inflight?.finish(mark);
    await countRedelivery(deps, channel, msg, spec, env, report);
    return;
  }
  const release = await acquireHandlerSlot(intHeader(msg, "x-suspect") > 0);
  try {
    await runHandler(deps, channel, msg, spec, env, handler, report, mark);
  } finally {
    release();
  }
}

/** Mark, run, settle (ack, retry or dead-letter), clear the mark. Runs inside a handler slot. */
async function runHandler(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, env: Envelope, handler: Handler, report: Report, mark: string): Promise<void> {
  await deps.inflight?.start(mark);
  let counts: { applied: number; duplicate: number };
  try {
    counts = await runCountingInbox(() => handler(env));
  } catch (err) {
    await deps.inflight?.finish(mark);
    await onFailure(deps, channel, msg, spec, env, err, report);
    return;
  }
  await deps.crashPoint?.("consume.after-handler");
  safeAck(deps, channel, msg);
  await deps.inflight?.finish(mark);
  report.outcome = counts.duplicate > 0 && counts.applied === 0 ? "duplicate" : "applied";
}

/**
 * The failure path itself failed (a publish to the wait tier or the dead-letter queue was refused while the
 * channel stayed open): nack with requeue after a pause, so the message is neither lost nor left unacked
 * holding a prefetch slot. Its in-flight mark is set again first, so the redelivery counts as an attempt.
 */
async function requeueAfterFailure(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, report: Report, err: unknown, mark: string | null): Promise<void> {
  Object.assign(report, { outcome: "requeued", reason: reasonOf(err) });
  if (mark !== null) await deps.inflight?.start(mark);
  await sleep(pauseMs(deps));
  try {
    channel.nack(msg, false, true);
  } catch {
    // Channel gone: the broker redelivers anyway.
  }
}

const LEVEL: Record<Outcome, "info" | "warn" | "error"> = {
  applied: "info",
  duplicate: "info",
  redelivered: "warn",
  retry: "warn",
  "infra-retry": "warn",
  "dead-letter": "warn",
  requeued: "error",
};

/** One line per delivery: queue, type, fact id, outcome, attempt, duration. Ids only, never the payload. */
function logDelivery(deps: BusDeps, spec: ConsumerSpec, parsed: Parsed, report: Report, durationMs: number): void {
  const fields = {
    queue: spec.queue,
    type: parsed.ok ? parsed.env.type : null,
    eventId: parsed.ok ? parsed.env.id : null,
    outcome: report.outcome,
    attempt: report.attempt,
    durationMs,
    ...(report.reason === undefined ? {} : { reason: report.reason }),
  };
  deps.logger[LEVEL[report.outcome]](fields, "message handled");
}

async function onDelivery(deps: BusDeps, channel: ConfirmChannel, msg: ConsumeMessage, spec: ConsumerSpec, handler: Handler): Promise<void> {
  const started = deps.realNow();
  const parsed = parseMessage(msg.content, spec.job);
  await deps.withTrace(parsed.ok ? parsed.env.traceId : headerTraceId(msg), async () => {
    const report: Report = { outcome: "applied", attempt: attemptsSoFar(msg) + 1 };
    try {
      await settle(deps, channel, msg, spec, parsed, handler, report);
    } catch (err) {
      await requeueAfterFailure(deps, channel, msg, report, err, parsed.ok ? markOf(spec, parsed.env) : null);
    }
    logDelivery(deps, spec, parsed, report, Math.round(deps.realNow() - started));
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
 * Consumes this service's events queues: `<service>.events`, plus `<service>.critical` when the declared
 * topology gives it a fast lane (lookup). The queues carry every binding the declared topology gives the
 * service; a delivery of a type and version not in `bindings` is dead-lettered with an alert (visible and
 * requeueable), never acked silently. Call once per process with every binding; the handler dispatches on
 * `env.type`. Prefetch per queue is `deps.eventsPrefetch` (EVENTS_PREFETCH, default 4).
 */
export function subscribeEvents(
  deps: BusDeps,
  bindings: { type: string; versions: number[] }[],
  handler: (env: Envelope) => Promise<void>,
): void {
  const routingKeys = bindings.flatMap((b) => b.versions.map((version) => routingKeyFor(b.type, version)));
  checkDeclared(deps.serviceName, routingKeys);
  const handled = new Set(routingKeys);
  const guarded = async (env: Envelope): Promise<void> => {
    const key = routingKeyFor(env.type, env.version);
    if (!handled.has(key)) throw new PermanentError(`no handler for ${key} in ${deps.serviceName}`);
    await handler(env);
  };
  const lanes = hasDeclaredSubscriptions(deps.serviceName)
    ? eventLanesOf(deps.serviceName)
    : [{ queue: eventsQueueFor(deps.serviceName), routingKeys }];
  const prefetch = deps.eventsPrefetch ?? DEFAULT_EVENTS_PREFETCH;
  for (const lane of lanes) {
    startConsumer(
      deps,
      { queue: lane.queue, prefetch, maxAttempts: DEFAULT_MAX_ATTEMPTS, declareQueue: (ch) => assertEventsQueue(ch, lane.queue, lane.routingKeys) },
      guarded,
    );
  }
}

/**
 * Consumes a work queue. Jobs are idempotent by natural key, so no inbox is involved. Every delivery is
 * checked before the handler sees it: envelope type `job.<queue>` v1 and the payload against
 * `JOB_SCHEMAS[queue]` from `@ph/contracts`. An invalid job goes to the dead-letter queue at once, without
 * retry, and the handler receives the parsed payload.
 */
export function consumeJobs(
  deps: BusDeps,
  queue: QueueName,
  opts: { prefetch: number; maxAttempts?: number },
  handler: (env: Envelope) => Promise<void>,
): void {
  startConsumer(
    deps,
    {
      queue,
      prefetch: opts.prefetch,
      maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      declareQueue: async () => undefined,
      job: { type: jobTypeFor(queue), schema: JOB_SCHEMAS[queue] },
    },
    handler,
  );
}

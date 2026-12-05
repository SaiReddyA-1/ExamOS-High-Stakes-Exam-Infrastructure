import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { bigserial, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import {
  EVENTS_EXCHANGE,
  JOBS_EXCHANGE,
  JOB_SCHEMAS,
  QUEUE_MAX_PRIORITY,
  getSchema,
  jobTypeFor,
  routingKeyFor,
  type Envelope,
  type QueueName,
} from "@ph/contracts";
import type { BusDeps } from "./bus/deps.js";
import { PermanentError } from "./errors.js";

/**
 * Every message a service sends is first a row here, written in the same transaction as the state
 * change it announces. The relay publishes rows later. Rows are never deleted: this is the history.
 */
export const outboxTable = pgTable(
  "outbox",
  {
    outboxId: uuid("outbox_id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    eventId: uuid("event_id").notNull(),
    kind: text("kind").notNull(),
    exchange: text("exchange").notNull(),
    routingKey: text("routing_key").notNull(),
    priority: integer("priority"),
    envelope: jsonb("envelope").$type<Envelope>().notNull(),
    traceId: text("trace_id").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [
    check("ck_outbox_kind", sql`${t.kind} in ('event', 'job')`),
    // The relay's query: unpublished rows, highest relay priority first, then seq (see RELAY_ORDER in relay.ts).
    // Partial, so it stays small however long the history grows.
    index("ix_outbox_relay_order").on(sql`coalesce(priority, 5) desc`, t.seq).where(sql`published_at is null`),
    index("ix_outbox_trace_id").on(t.traceId),
  ],
);

/** Anything that can run a statement: the database or a transaction. Pass the transaction. */
export interface SqlExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

type OutboxContext = Pick<BusDeps, "serviceName" | "now" | "currentTraceId">;
let context: OutboxContext | undefined;

/**
 * Gives `emit` and `enqueue` the producer name, the clock and the trace. `startRelay`,
 * `subscribeEvents` and `consumeJobs` call it, and so should whatever builds `BusDeps` at startup.
 */
export function configureOutbox(deps: OutboxContext): void {
  context = { serviceName: deps.serviceName, now: deps.now, currentTraceId: deps.currentTraceId };
}

function requireContext(): OutboxContext {
  if (!context) throw new Error("configureOutbox(deps) must run before emit or enqueue");
  return context;
}

function buildEnvelope(type: string, version: number, subject: string, payload: unknown, id?: string): Envelope {
  const ctx = requireContext();
  return {
    id: id ?? randomUUID(),
    type,
    version,
    occurredAt: ctx.now().toISOString(),
    producer: ctx.serviceName,
    traceId: ctx.currentTraceId(),
    subject,
    payload,
  };
}

interface OutboxRowInput {
  kind: "event" | "job";
  exchange: string;
  routingKey: string;
  priority: number | null;
  env: Envelope;
}

async function insertRow(tx: SqlExecutor, row: OutboxRowInput): Promise<void> {
  await tx.execute(sql`
    insert into outbox (outbox_id, event_id, kind, exchange, routing_key, priority, envelope, trace_id)
    values (${randomUUID()}, ${row.env.id}, ${row.kind}, ${row.exchange}, ${row.routingKey},
            ${row.priority}, ${JSON.stringify(row.env)}::jsonb, ${row.env.traceId})`);
}

/**
 * Records an event in the outbox inside the caller's transaction. Publishing the same fact in two
 * versions during a migration: call `emit` twice with the same `opts.id`.
 */
export async function emit(
  tx: SqlExecutor,
  type: string,
  version: number,
  subject: string,
  payload: unknown,
  opts?: { id?: string },
): Promise<void> {
  const schema = getSchema(type, version);
  if (schema) {
    const result = schema.safeParse(payload);
    if (!result.success) throw new PermanentError(`invalid payload for ${type} v${version}: ${result.error.message}`);
  }
  const env = buildEnvelope(type, version, subject, payload, opts?.id);
  await insertRow(tx, { kind: "event", exchange: EVENTS_EXCHANGE, routingKey: routingKeyFor(type, version), priority: null, env });
}

/**
 * Records a job in the outbox inside the caller's transaction, so the state and the job commit together. The
 * payload is checked against JOB_SCHEMAS[queue] here (the producer) as well as in consumeJobs (the consumer).
 */
export async function enqueue(
  tx: SqlExecutor,
  queue: QueueName,
  payload: unknown,
  opts?: { priority?: number },
): Promise<void> {
  const checked = JOB_SCHEMAS[queue].safeParse(payload);
  if (!checked.success) throw new PermanentError(`invalid payload for job ${queue}: ${checked.error.message}`);
  const priority = opts?.priority ?? null;
  const maxPriority = QUEUE_MAX_PRIORITY[queue];
  if (priority !== null && (maxPriority === undefined || !Number.isInteger(priority) || priority < 0 || priority > maxPriority)) {
    throw new Error(`priority ${priority} is not valid for queue ${queue}`);
  }
  const env = buildEnvelope(jobTypeFor(queue), 1, queue, payload);
  await insertRow(tx, { kind: "job", exchange: JOBS_EXCHANGE, routingKey: queue, priority, env });
}

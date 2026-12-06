import { Router } from "express";
import type pg from "pg";
import { ReplayRequestSchema, RequeueRequestSchema } from "@ph/contracts";
import { runInvariants } from "../invariants.js";
import { logger } from "../logger.js";
import { requireRole } from "./auth.js";
import { notFound } from "./errors.js";
import type { MgmtClient } from "./mgmt.js";
import { dlqOf } from "./service-queues.js";
import { parse } from "./validate.js";

export interface OpsDeps {
  service: string;
  pool: pg.Pool;
  queues: string[];
  mgmt: MgmtClient;
  /** Exact ready count from the broker (AMQP passive declare); null when it cannot be read. */
  readyCount?: (queue: string) => Promise<number | null>;
}

const UNDEFINED_TABLE = "42P01";

/**
 * Management statistics lag behind the queue (refreshed about every 5 s, later under load), so a fresh burst can
 * read as 0. The broker's exact ready count, when it could be read, wins whenever it is larger: never "quiet"
 * while messages wait. Unacked comes from the statistics only (bounded by the consumers' prefetch).
 */
export function mergeReady<T extends { exists: boolean; ready: number }>(depth: T, exact: number | null): T {
  if (exact === null) return depth;
  return { ...depth, exists: true, ready: Math.max(depth.ready, exact) };
}

async function selectIfTable(pool: pg.Pool, text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
  try {
    return (await pool.query(text, values)).rows as Record<string, unknown>[];
  } catch (err) {
    if ((err as { code?: string }).code === UNDEFINED_TABLE) return [];
    throw err;
  }
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function envelopeFields(envelope: unknown): { type: string; version: number; subject: string; occurredAt: string } {
  const e = (envelope ?? {}) as Record<string, unknown>;
  return {
    type: String(e.type ?? ""),
    version: Number(e.version ?? 0),
    subject: String(e.subject ?? ""),
    occurredAt: String(e.occurredAt ?? ""),
  };
}

/** Unpublished outbox rows and the age of the oldest in ms, by the database's clock (technical time). */
export async function outboxBacklog(pool: pg.Pool): Promise<{ unpublished: number; oldestAgeMs: number | null }> {
  const rows = await selectIfTable(
    pool,
    `SELECT count(*)::int AS unpublished,
            floor(extract(epoch FROM (now() - min(created_at))) * 1000)::bigint AS oldest_age_ms
       FROM outbox WHERE published_at IS NULL`,
    [],
  );
  const row = rows[0];
  const unpublished = Number(row?.unpublished ?? 0);
  const age = row?.oldest_age_ms;
  return { unpublished, oldestAgeMs: unpublished === 0 || age === null || age === undefined ? null : Math.max(0, Number(age)) };
}

export function opsRouter(deps: OpsDeps): Router {
  const router = Router();
  router.use(requireRole("controller"));

  router.get("/invariants", async (_req, res) => {
    res.json(await runInvariants());
  });

  router.get("/trace/:traceId", async (req, res) => {
    const traceId = String(req.params.traceId);
    const out = await selectIfTable(
      deps.pool,
      "SELECT event_id, kind, routing_key, envelope, published_at FROM outbox WHERE trace_id = $1 ORDER BY seq",
      [traceId],
    );
    const inbox = await selectIfTable(
      deps.pool,
      "SELECT consumer, event_id, type, received_at FROM inbox WHERE trace_id = $1 ORDER BY received_at",
      [traceId],
    );
    res.json({
      service: deps.service,
      outbox: out.map((r) => ({
        eventId: String(r.event_id),
        kind: String(r.kind),
        routingKey: String(r.routing_key),
        ...envelopeFields(r.envelope),
        publishedAt: iso(r.published_at),
      })),
      inbox: inbox.map((r) => ({
        consumer: String(r.consumer),
        eventId: String(r.event_id),
        type: String(r.type),
        receivedAt: iso(r.received_at) ?? "",
      })),
    });
  });

  // Depths come from the management API, which refreshes its statistics about every 5 seconds. The outbox
  // backlog comes from this service's database: committed facts the relay has not yet had confirmed, which a
  // queue depth cannot show (the runner's quiesce waits for both).
  router.get("/queues", async (_req, res) => {
    const names = deps.queues.flatMap((q) => [q, dlqOf(q)]);
    const [queues, outbox] = await Promise.all([
      Promise.all(names.map(async (name) => {
        const [depth, exact] = await Promise.all([deps.mgmt.depth(name), deps.readyCount ? deps.readyCount(name) : Promise.resolve(null)]);
        return { name, ...mergeReady(depth, exact) };
      })),
      outboxBacklog(deps.pool),
    ]);
    res.json({ queues, outbox });
  });

  router.post("/dlq/:queue/requeue", async (req, res) => {
    const queue = String(req.params.queue).replace(/\.dlq$/, "");
    if (!deps.queues.includes(queue)) throw notFound("QUEUE_NOT_FOUND");
    const { count = 100 } = parse(RequeueRequestSchema, req.body ?? {});
    let requeued = 0;
    for (const m of await deps.mgmt.take(dlqOf(queue), count)) {
      const props = m.properties as { priority?: number; content_type?: string };
      const routed = await deps.mgmt.publishToQueue(queue, m.payload, {
        delivery_mode: 2,
        content_type: props.content_type ?? "application/json",
        ...(props.priority === undefined ? {} : { priority: props.priority }),
        headers: { "x-attempts": 0 },
      });
      if (routed) requeued += 1;
      else logger.error({ queue }, "requeued message was not routed");
    }
    logger.info({ queue, requeued }, "dead letters requeued");
    res.json({ requeued });
  });

  router.post("/outbox/replay", async (req, res) => {
    const body = parse(ReplayRequestSchema, req.body ?? {});
    const where: string[] = [];
    const values: unknown[] = [];
    if (body.type !== undefined) {
      values.push(body.type);
      where.push(`envelope->>'type' = $${values.length}`);
    }
    if (body.fromSeq !== undefined) {
      values.push(body.fromSeq);
      where.push(`seq >= $${values.length}`);
    }
    if (body.toSeq !== undefined) {
      values.push(body.toSeq);
      where.push(`seq <= $${values.length}`);
    }
    const result = await deps.pool.query(
      `UPDATE outbox SET published_at = NULL WHERE published_at IS NOT NULL AND ${where.join(" AND ")}`,
      values,
    );
    logger.info({ replayed: result.rowCount ?? 0 }, "outbox rows queued for replay");
    res.json({ replayed: result.rowCount ?? 0 });
  });

  return router;
}

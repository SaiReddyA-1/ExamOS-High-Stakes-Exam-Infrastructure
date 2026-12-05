import { setTimeout as sleep } from "node:timers/promises";
import { asc, desc, inArray, isNull, sql } from "drizzle-orm";
import type { Options } from "amqplib";
import { isBusConnected, onBusClose, publishConfirmed } from "./bus/connection.js";
import type { BusDeps } from "./bus/deps.js";
import { configureOutbox, outboxTable } from "./outbox.js";

const BATCH_SIZE = 200;
const IDLE_POLL_MS = 100;
const BROKER_DOWN_POLL_MS = 500;
const ERROR_BACKOFF_MS = 1_000;

/**
 * Relay order (audit G1): a broker priority queue can only reorder what has reached it, so an urgent job
 * written after a large bulk run would otherwise wait for every bulk row to be relayed first. Rows go out by
 * priority, highest first, then in seq order. A row without a priority (every event, and jobs on queues
 * without priorities) counts as 5: ahead of bulk jobs (priority 1) so facts are never stuck behind a bulk
 * backlog, behind urgent jobs (priority 9). Matches the partial index ix_outbox_relay_order.
 */
// A literal, not a parameter, so the planner can match the index expression.
const relayPriority = sql`coalesce(priority, 5)`;

type OutboxRow = Pick<
  typeof outboxTable.$inferSelect,
  "outboxId" | "eventId" | "exchange" | "routingKey" | "priority" | "envelope" | "traceId"
>;

function publishRow(deps: BusDeps, row: OutboxRow, publishedAtSec: number): Promise<void> {
  const options: Options.Publish = {
    contentType: "application/json",
    messageId: row.eventId,
    type: row.envelope.type,
    // AMQP timestamp in seconds of technical time: lets an operator read how long a message has waited.
    timestamp: publishedAtSec,
    headers: { "x-trace-id": row.traceId },
  };
  if (row.priority !== null) options.priority = row.priority;
  return publishConfirmed(deps, row.exchange, row.routingKey, Buffer.from(JSON.stringify(row.envelope)), options);
}

/**
 * One batch in one transaction: lock up to 200 unpublished rows (SKIP LOCKED, so several relays of
 * one service share the work), publish them, wait for the broker's confirms, mark only the
 * confirmed rows, commit. A crash anywhere before the commit leaves every row unpublished, so it
 * is sent again later: at least once, never zero times.
 */
async function relayBatch(deps: BusDeps): Promise<{ locked: number; confirmed: number }> {
  return deps.db.transaction(async (tx) => {
    const rows = await tx
      .select({
        outboxId: outboxTable.outboxId,
        eventId: outboxTable.eventId,
        exchange: outboxTable.exchange,
        routingKey: outboxTable.routingKey,
        priority: outboxTable.priority,
        envelope: outboxTable.envelope,
        traceId: outboxTable.traceId,
      })
      .from(outboxTable)
      .where(isNull(outboxTable.publishedAt))
      .orderBy(desc(relayPriority), asc(outboxTable.seq))
      .limit(BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return { locked: 0, confirmed: 0 };
    const publishedAtSec = Math.floor(deps.realNow() / 1000);
    const results = await Promise.allSettled(rows.map((row) => publishRow(deps, row, publishedAtSec)));
    const confirmedIds = rows.filter((_, i) => results[i]?.status === "fulfilled").map((row) => row.outboxId);
    await deps.crashPoint?.("relay.after-publish");
    if (confirmedIds.length > 0) {
      await tx.update(outboxTable).set({ publishedAt: sql`now()` }).where(inArray(outboxTable.outboxId, confirmedIds));
    }
    return { locked: rows.length, confirmed: confirmedIds.length };
  });
}

async function nextDelay(deps: BusDeps): Promise<number> {
  if (!isBusConnected(deps)) return BROKER_DOWN_POLL_MS;
  const { locked, confirmed } = await relayBatch(deps);
  if (confirmed < locked) {
    deps.logger.warn({ unconfirmed: locked - confirmed }, "relay rows not confirmed, left unpublished");
    return ERROR_BACKOFF_MS;
  }
  return locked === BATCH_SIZE ? 0 : IDLE_POLL_MS;
}

async function runRelay(deps: BusDeps, state: { stopped: boolean }): Promise<void> {
  while (!state.stopped) {
    let delay: number;
    try {
      delay = await nextDelay(deps);
    } catch (err) {
      // Database or broker trouble: nothing was marked, so nothing is lost. Try again shortly.
      deps.logger.warn({ reason: err instanceof Error ? err.message : String(err) }, "relay batch failed");
      delay = ERROR_BACKOFF_MS;
    }
    if (delay > 0 && !state.stopped) await sleep(delay);
  }
}

/** Starts the outbox relay loop of this process. Polls every 100 ms of real time when idle. */
export function startRelay(deps: BusDeps): void {
  configureOutbox(deps);
  const state = { stopped: false };
  const done = runRelay(deps, state);
  onBusClose(async () => {
    state.stopped = true;
    await done;
  });
}

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Envelope } from "@ph/contracts";
import { noteInboxResult } from "./bus/message-context.js";

/** One row per (consumer, fact) ever applied. The primary key is what makes a redelivery harmless. */
export const inboxTable = pgTable(
  "inbox",
  {
    consumer: text("consumer").notNull(),
    eventId: uuid("event_id").notNull(),
    type: text("type").notNull(),
    traceId: text("trace_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "pk_inbox", columns: [t.consumer, t.eventId] })],
);

/** The transaction object `db.transaction` hands to its callback. */
export type Tx = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/**
 * Applies `fn` at most once per (consumer, event id). The inbox row and the effects of `fn`
 * (including any outbox rows it writes) commit in one transaction, so either both exist or neither.
 * A second delivery finds the row and returns "duplicate" without calling `fn`. A concurrent
 * second delivery waits on the primary key until the first commits, then sees the row.
 */
export async function handleOnce(
  db: NodePgDatabase,
  consumer: string,
  env: Envelope,
  fn: (tx: Tx) => Promise<void>,
): Promise<"applied" | "duplicate"> {
  const result = await db.transaction(async (tx): Promise<"applied" | "duplicate"> => {
    const inserted = await tx
      .insert(inboxTable)
      .values({ consumer, eventId: env.id, type: env.type, traceId: env.traceId })
      .onConflictDoNothing()
      .returning({ eventId: inboxTable.eventId });
    if (inserted.length === 0) return "duplicate";
    await fn(tx);
    return "applied";
  });
  // After the commit, for the consume wrapper's per-message log line (outcome applied or duplicate).
  noteInboxResult(result);
  return result;
}

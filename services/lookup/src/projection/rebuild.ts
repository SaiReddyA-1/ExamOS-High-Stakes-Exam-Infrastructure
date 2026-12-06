import type pg from "pg";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { Envelope } from "@ph/contracts";
import { logger } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { applyEvent } from "./apply.js";

/** Synthetic revisions (load test data) have no snapshot or events behind them, so a rebuild leaves them alone. */
export const SYNTHETIC_KEY = "synthetic";
const REBUILD_LOCK = 727002;
const PAGE = 1000;

// Table name and the columns that order it. Written out, never built from input.
const HASHED: Record<string, string> = {
  candidates: "candidate_id",
  revisions: "revision_no",
  result_entries: "revision_no, candidate_id",
  cards: "card_id",
  card_runs: "run_id",
  timeline: "event_id",
  sheet_owners: "sheet_id",
  dept_selections: "revision_no, department_id, candidate_id",
  dept_changes: "department_id, seq",
  alerts: "event_id",
};

export type TableHashes = Record<string, { rows: number; md5: string }>;

/** md5 of every row in primary key order, per table: equal hashes mean equal tables. */
export async function tableHashes(pool: pg.Pool): Promise<TableHashes> {
  const out: TableHashes = {};
  for (const [table, order] of Object.entries(HASHED)) {
    const { rows } = await pool.query<{ n: string; h: string }>(
      `select count(*)::text as n, md5(coalesce(string_agg(t::text, '|' order by ${order}), '')) as h from ${table} t`,
    );
    out[table] = { rows: Number(rows[0]?.n ?? 0), md5: rows[0]?.h ?? "" };
  }
  return out;
}

async function clearDerived(tx: Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0]): Promise<void> {
  // Candidates that an event created are rebuilt; any other row (load test data) stays.
  await tx.execute(sql`delete from candidates where candidate_id in (select envelope->'payload'->>'candidateId' from event_log where type = 'application.confirmed')`);
  await tx.execute(sql`delete from result_entries where revision_no in (select revision_no from revisions where snapshot_key <> ${SYNTHETIC_KEY})`);
  await tx.execute(sql`delete from dept_selections where revision_no in (select revision_no from revisions where snapshot_key <> ${SYNTHETIC_KEY})`);
  await tx.execute(sql`delete from revisions where snapshot_key <> ${SYNTHETIC_KEY}`);
  await tx.execute(sql`truncate cards, card_runs, timeline, sheet_owners, dept_changes, alerts`);
}

export interface RebuildReport {
  replayed: number;
  before: TableHashes;
  after: TableHashes;
  identical: boolean;
}

/**
 * Rebuilds every read model from the event log, in arrival order, inside one transaction: readers see the old
 * tables until the commit. Snapshots are read again from the object store and checked against their sha256.
 */
export async function rebuild(pool: pg.Pool, db: NodePgDatabase, settings: LookupSettings): Promise<RebuildReport> {
  const before = await tableHashes(pool);
  let replayed = 0;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${REBUILD_LOCK})`);
    await clearDerived(tx);
    let after = 0;
    for (;;) {
      const { rows } = await tx.execute<{ seq: number; envelope: Envelope }>(
        sql`select seq, envelope from event_log where seq > ${after} order by seq limit ${PAGE}`,
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        await applyEvent(tx, row.envelope, settings);
        after = Number(row.seq);
        replayed += 1;
      }
    }
  });
  const afterHashes = await tableHashes(pool);
  const identical = JSON.stringify(before) === JSON.stringify(afterHashes);
  logger.info({ replayed, identical }, "read models rebuilt");
  return { replayed, before, after: afterHashes, identical };
}

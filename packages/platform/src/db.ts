import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { logger } from "./logger.js";

let defaultPoolMax = 5;
const MIGRATION_LOCK_KEY = 727001;

export interface DbTimeouts {
  /** Waiting for a free pooled connection or a new one (pg connectionTimeoutMillis). */
  connectMs: number;
  /** Per statement, set as a session default; a long job can raise it with SET LOCAL statement_timeout. 0 is off. */
  statementMs: number;
  /** A transaction left open and idle is ended by the server after this. 0 is off. */
  idleInTransactionMs: number;
}

let timeouts: DbTimeouts = { connectMs: 5_000, statementMs: 30_000, idleInTransactionMs: 60_000 };

export function setDefaultPoolMax(max: number): void {
  defaultPoolMax = max;
}

/** Called by initPlatform with DB_CONNECT_TIMEOUT_MS, DB_STATEMENT_TIMEOUT_MS and DB_IDLE_TX_TIMEOUT_MS. */
export function setDbTimeouts(next: DbTimeouts): void {
  timeouts = { ...next };
}

/**
 * One pool per process (max DB_POOL_MAX, default 5). A PostgreSQL restart is survived: errors are logged and the
 * pool reconnects. Every connection carries the timeouts above, so a hung database turns into an error
 * (which the consume wrapper treats as an infrastructure failure) instead of a handler waiting forever.
 */
export function createDb(url: string, max?: number): { pool: pg.Pool; db: NodePgDatabase } {
  const pool = new pg.Pool({
    connectionString: url,
    max: max ?? defaultPoolMax,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: timeouts.connectMs,
    statement_timeout: timeouts.statementMs,
    idle_in_transaction_session_timeout: timeouts.idleInTransactionMs,
  });
  pool.on("error", (err: Error) => logger.warn({ err: err.name }, "database pool error"));
  return { pool, db: drizzle(pool) };
}

/** Runs the committed Drizzle migrations under an advisory lock, so many replicas can start together. */
export async function runMigrations(pool: pg.Pool, folder: string): Promise<void> {
  const client = await pool.connect();
  try {
    // Another replica may hold the lock for a while, and a migration may run long: no statement limit here.
    await client.query("SET statement_timeout = 0");
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: folder });
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
      await client.query("RESET statement_timeout");
    }
  } finally {
    client.release();
  }
}

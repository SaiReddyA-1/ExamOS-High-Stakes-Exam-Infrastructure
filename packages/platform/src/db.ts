import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { logger } from "./logger.js";

let defaultPoolMax = 5;
const MIGRATION_LOCK_KEY = 727001;

export function setDefaultPoolMax(max: number): void {
  defaultPoolMax = max;
}

/** One pool per process (max DB_POOL_MAX, default 5). A PostgreSQL restart is survived: errors are logged and the pool reconnects. */
export function createDb(url: string, max?: number): { pool: pg.Pool; db: NodePgDatabase } {
  const pool = new pg.Pool({ connectionString: url, max: max ?? defaultPoolMax, idleTimeoutMillis: 10_000 });
  pool.on("error", (err: Error) => logger.warn({ err: err.name }, "database pool error"));
  return { pool, db: drizzle(pool) };
}

/** Runs the committed Drizzle migrations under an advisory lock, so many replicas can start together. */
export async function runMigrations(pool: pg.Pool, folder: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: folder });
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

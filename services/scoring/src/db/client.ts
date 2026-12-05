import { sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Tx } from "@ph/platform";

/** The database or a transaction: pass the transaction whenever there is one. */
export type Db = NodePgDatabase | Tx;

/**
 * Rows of a raw query. Raw queries cast dates, timestamps and counts to text or int in SQL, so values arrive as
 * the strings and numbers the types say (pg would otherwise turn dates into Date objects and counts into strings).
 */
export async function rows<T extends Record<string, unknown>>(db: Db, query: SQL): Promise<T[]> {
  const result = await db.execute<T>(query);
  return result.rows as T[];
}

export async function one<T extends Record<string, unknown>>(db: Db, query: SQL): Promise<T | undefined> {
  return (await rows<T>(db, query))[0];
}

/** A timestamptz column as ISO 8601 text in UTC ("2026-12-20T04:30:00.000Z"). */
export const isoText = (column: SQL) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

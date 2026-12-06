import { redis } from "@ph/platform";
import { clearLocalFailures } from "./read/limiter.js";

const DELETE_BATCH = 500;

/**
 * Deletes every key that matches `pattern`, walking the keyspace with SCAN and unlinking in batches.
 * KEYS plus one DEL with every key spread into its arguments overflowed the call stack after the load test
 * had cached about 100,000 results (G1: /control/reset answered 500), and KEYS blocks Redis while it runs.
 */
export async function deleteMatching(client: Pick<typeof redis, "scan" | "unlink">, pattern: string): Promise<number> {
  let cursor = "0";
  let deleted = 0;
  do {
    const [next, keys] = await client.scan(cursor, "MATCH", pattern, "COUNT", 1000);
    cursor = next;
    for (let i = 0; i < keys.length; i += DELETE_BATCH) deleted += await client.unlink(...keys.slice(i, i + DELETE_BATCH));
  } while (cursor !== "0");
  return deleted;
}

/** After /control/reset has emptied the tables: forget every cached value and failed-attempt counter of this slot. */
export function lookupReset(invalidate: () => void): () => Promise<void> {
  return async () => {
    for (const pattern of ["res:*", "cand:*", "lf:*"]) await deleteMatching(redis, pattern);
    clearLocalFailures();
    invalidate();
  };
}

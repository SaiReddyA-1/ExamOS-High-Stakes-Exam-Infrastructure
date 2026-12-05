import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { setSetting } from "./db/queries.js";
import { DRY_RUN_SETTING } from "./usecases/start-run.js";

/**
 * Runs after /control/reset truncated every table: puts the switches back to their defaults
 * explicitly, so a reset state never depends on what was left in a previous test.
 */
export function allocationReset(db: NodePgDatabase): () => Promise<void> {
  return async () => {
    await setSetting(db, DRY_RUN_SETTING, false);
  };
}

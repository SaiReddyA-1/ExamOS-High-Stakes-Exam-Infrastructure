import { fileURLToPath } from "node:url";
import { assertTopology, buildBusDeps, closeBus, consumeJobs, createDb, initPlatform, loadConfig, logger, runMigrations, startRelay } from "@ph/platform";
import { handleAllocationJob } from "./jobs/allocation-jobs.js";
import { MAX_RUN_ATTEMPTS } from "./usecases/run-full.js";

// Runs allocation jobs one at a time (prefetch 1) and relays the outbox rows they write.
const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
const deps = buildBusDeps(config, pool, db);
await assertTopology(deps);
startRelay(deps);
consumeJobs(deps, "allocation.jobs", { prefetch: 1, maxAttempts: MAX_RUN_ATTEMPTS }, async (env) => {
  await handleAllocationJob(db, deps.serviceName, env);
});
logger.info("allocation worker ready");

process.once("SIGTERM", () => {
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

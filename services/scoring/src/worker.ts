import { fileURLToPath } from "node:url";
import { SNAPSHOT_BUCKET } from "@ph/contracts";
import {
  assertTopology, buildBusDeps, closeBus, consumeJobs, createDb, every, initPlatform, logger, runMigrations, startRelay, storage,
} from "@ph/platform";
import { loadScoringConfig } from "./config.js";
import { jobHandler } from "./jobs/index.js";
import { managementDepth, workerTick } from "./jobs/sweeper.js";

// scoring-worker: rescore chunks, normalise and build_revision jobs, its own outbox relay, and the tick that starts
// the final pipeline, wakes waiting steps and re-enqueues only lost work.
const config = loadScoringConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
await storage.ensureBucket(SNAPSHOT_BUCKET);
const deps = buildBusDeps(config, pool, db);
await assertTopology(deps);
startRelay(deps);
consumeJobs(deps, "scoring.jobs", { prefetch: config.SCORING_JOBS_PREFETCH }, jobHandler(db));
const stopTick = every("scoring.worker-tick", config.SCORING_TICK_MS, () =>
  workerTick({
    db, staleMs: config.CHUNK_STALE_MS, stepWaitLimitMs: config.STEP_WAIT_LIMIT_MS, chunkMaxSweeps: config.CHUNK_MAX_SWEEPS, depth: managementDepth(config),
  }),
);
logger.info({ prefetch: config.SCORING_JOBS_PREFETCH }, "scoring worker started");

process.once("SIGTERM", () => {
  stopTick();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

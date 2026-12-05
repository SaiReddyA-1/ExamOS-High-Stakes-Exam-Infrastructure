import { assertTopology, buildBusDeps, closeBus, createDb, initPlatform, loadConfig, logger } from "@ph/platform";

// No jobs yet: the process declares the broker topology and stays up. Wave 1 adds consumers, the relay and sweepers.
const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await assertTopology(buildBusDeps(config, pool, db));
logger.info("idle, no work yet");
const keepAlive = setInterval(() => undefined, 60_000);

process.once("SIGTERM", () => {
  clearInterval(keepAlive);
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

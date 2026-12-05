import { fileURLToPath } from "node:url";
import {
  assertTopology, buildBusDeps, closeBus, consumeJobs, createDb, crashPoint, every, initPlatform, loadConfig, logger,
  runMigrations, startRelay, storage,
} from "@ph/platform";
import { loadAdmitcardSettings } from "./config.js";
import { ADMIT_CARDS_BUCKET } from "./domain/card.js";
import { handleGenerateJob } from "./jobs/generate.js";
import { sweepOnce } from "./sweeper.js";

const config = loadConfig();
initPlatform(config);
const settings = loadAdmitcardSettings();
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
await storage.ensureBucket(ADMIT_CARDS_BUCKET);

const bus = buildBusDeps(config, pool, db);
await assertTopology(bus);
// Every worker also publishes the outbox, so events written here do not wait for the api container.
startRelay(bus);
consumeJobs(bus, "admitcard.generate", { prefetch: settings.ADMITCARD_PREFETCH }, (env) =>
  handleGenerateJob({ db, publicBaseUrl: settings.PUBLIC_BASE_URL, crashPoint }, env),
);
every("admitcard.sweep", settings.ADMITCARD_SWEEP_INTERVAL_MS, () => sweepOnce(db, config, settings.ADMITCARD_SWEEP_STALE_SECONDS));
logger.info({ prefetch: settings.ADMITCARD_PREFETCH }, "admitcard worker ready");

process.once("SIGTERM", () => {
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

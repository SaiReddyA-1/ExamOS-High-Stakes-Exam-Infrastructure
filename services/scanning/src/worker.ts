import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScanningIngestJobSchema } from "@ph/contracts";
import {
  assertTopology, buildBusDeps, closeBus, consumeJobs, createDb, crashPoint, initPlatform, loadConfig, logger, PermanentError,
  runMigrations, startRelay, storage,
} from "@ph/platform";
import { BUCKET, loadScanningConfig } from "./config.js";
import type { ScanDeps } from "./deps.js";
import { ingestSheet } from "./usecases/ingest-sheet.js";

const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle"));
await storage.ensureBucket(BUCKET);

const cfg = loadScanningConfig();
const deps: ScanDeps = { db, cfg, crashPoint };
// Events leave under the owning service's name, not the container's, whatever SERVICE_NAME the container has.
const busDeps = buildBusDeps({ ...config, SERVICE_NAME: "scanning" }, pool, db);
await assertTopology(busDeps);
startRelay(busDeps);
consumeJobs(busDeps, "scanning.ingest", { prefetch: cfg.INGEST_PREFETCH }, async (env) => {
  const job = ScanningIngestJobSchema.safeParse(env.payload);
  if (!job.success) throw new PermanentError("invalid scanning.ingest payload");
  await ingestSheet(deps, job.data.sheetId);
});
logger.info("ingest consumer started");

process.once("SIGTERM", () => {
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

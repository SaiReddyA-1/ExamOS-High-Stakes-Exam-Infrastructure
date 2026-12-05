import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BusDeps } from "@ph/platform";
import {
  assertTopology, closeBus, createApp, createDb, crashPoint, initPlatform, loadConfig, logger, registerInvariants, runMigrations,
  startRelay, storage,
} from "@ph/platform";
import { BUCKET, loadScanningConfig } from "./config.js";
import type { ScanDeps } from "./deps.js";
import { scanningChecks } from "./invariants.js";
import { hubRouter } from "./routes/hub.js";
import { staffRouter } from "./routes/staff.js";

const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle"));
await storage.ensureBucket(BUCKET);

const deps: ScanDeps = { db, cfg: loadScanningConfig(), crashPoint };
registerInvariants(() => scanningChecks(db));
const app = createApp({
  config, pool, db,
  routes: (a) => {
    a.use(hubRouter(deps));
    a.use(staffRouter(deps));
  },
});
const busDeps = app.locals.busDeps as BusDeps;
// The whole broker topology exists before this process emits or consumes anything.
await assertTopology(busDeps);
startRelay(busDeps);
const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

import { fileURLToPath } from "node:url";
import {
  assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger, registerInvariants, registerReset, runMigrations,
  startRelay, type BusDeps,
} from "@ph/platform";
import { loadLookupSettings } from "./config.js";
import { lookupChecks } from "./invariants.js";
import { createInvariantsSummary } from "./read/proof.js";
import { createRevisionsCache } from "./read/revisions.js";
import { createProgress } from "./read/status.js";
import type { ReadDeps } from "./read/results.js";
import { lookupReset } from "./reset.js";
import { adminRouter } from "./routes/admin.js";
import { meRouter } from "./routes/me.js";
import { publicRouter } from "./routes/public.js";
import { staffRouter } from "./routes/staff.js";

const config = loadConfig();
initPlatform(config);
const settings = loadLookupSettings();
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));

const revisions = createRevisionsCache(pool, settings.LOOKUP_REVISIONS_TTL_MS);
const read: ReadDeps = { pool, settings, revisions };
const progress = createProgress(pool);
const invariants = createInvariantsSummary(settings);

registerInvariants(lookupChecks(pool));
registerReset(lookupReset(() => revisions.invalidate()));

const app = createApp({
  config,
  pool,
  db,
  routes: (a) => {
    a.use(publicRouter(read, pool, invariants));
    a.use(meRouter(read, pool, progress));
    a.use(staffRouter(read, pool));
    a.use(adminRouter(pool, db, settings, async () => revisions.invalidate(), config.CONTROL_API));
  },
});
// The events queues exist before anything is emitted, so facts published before the projector first starts wait for it.
const bus = app.locals.busDeps as BusDeps;
await assertTopology(bus);
startRelay(bus);
const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

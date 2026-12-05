import { fileURLToPath } from "node:url";
import {
  assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger, registerInvariants, runMigrations,
  startRelay, storage, subscribeEvents, type BusDeps,
} from "@ph/platform";
import { loadAdmitcardSettings } from "./config.js";
import { projectionHandler } from "./consumers/projections.js";
import { ADMIT_CARDS_BUCKET } from "./domain/card.js";
import { admitcardChecks } from "./invariants.js";
import { adminRouter } from "./routes/admin.js";
import { publicRouter } from "./routes/public.js";

const config = loadConfig();
initPlatform(config);
loadAdmitcardSettings();
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
await storage.ensureBucket(ADMIT_CARDS_BUCKET);

const app = createApp({
  config,
  pool,
  db,
  routes: (a) => {
    a.use(adminRouter(db));
    a.use(publicRouter(db));
  },
});
const bus = app.locals.busDeps as BusDeps;
await assertTopology(bus);
registerInvariants(admitcardChecks(db));
startRelay(bus);
// The whole admitcard.events row: every type in it is handled here.
subscribeEvents(
  bus,
  [
    { type: "application.confirmed", versions: [1] },
    { type: "photo.updated", versions: [1] },
    { type: "seat.assigned", versions: [1] },
  ],
  projectionHandler(db),
);
const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

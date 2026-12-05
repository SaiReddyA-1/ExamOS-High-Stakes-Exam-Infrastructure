import { fileURLToPath } from "node:url";
import { EVENT_SUBSCRIPTIONS, SNAPSHOT_BUCKET } from "@ph/contracts";
import type { BusDeps } from "@ph/platform";
import {
  assertTopology, closeBus, createApp, createDb, initPlatform, logger, registerInvariants, registerReset, runMigrations, startRelay,
  storage, subscribeEvents,
} from "@ph/platform";
import { loadScoringConfig } from "./config.js";
import { eventHandler } from "./consumers/index.js";
import { scoringSelfChecks } from "./invariants.js";
import { resetScoring } from "./reset.js";
import { mountRoutes } from "./routes/index.js";

const config = loadScoringConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
await storage.ensureBucket(SNAPSHOT_BUCKET);
registerInvariants(() => scoringSelfChecks(db));
registerReset(resetScoring);

const app = createApp({ config, pool, db, routes: (a) => mountRoutes(a, { db, config }) });
const deps = app.locals.busDeps as BusDeps;
// The whole broker topology exists before this process emits or consumes anything.
await assertTopology(deps);
startRelay(deps);
subscribeEvents(deps, [...(EVENT_SUBSCRIPTIONS.scoring ?? [])], eventHandler(db));
const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

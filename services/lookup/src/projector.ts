import { fileURLToPath } from "node:url";
import {
  assertTopology, buildBusDeps, closeBus, createDb, initPlatform, loadConfig, logger, runMigrations, startRelay, subscribeEvents,
} from "@ph/platform";
import { EVENT_SUBSCRIPTIONS } from "@ph/contracts";
import { loadLookupSettings } from "./config.js";
import { projectionHandler } from "./projection/handler.js";

const config = loadConfig();
initPlatform(config);
const settings = loadLookupSettings();
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));

// This process consumes lookup.events and lookup.critical, so its bus identity is the owning service.
const bus = buildBusDeps({ ...config, SERVICE_NAME: "lookup" }, pool, db);
await assertTopology(bus);
startRelay(bus);
const bindings = (EVENT_SUBSCRIPTIONS.lookup ?? []).map((b) => ({ type: b.type, versions: [...b.versions] }));
subscribeEvents(bus, bindings, projectionHandler(db, settings));
logger.info({ types: bindings.length }, "lookup projector ready");

process.once("SIGTERM", () => {
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

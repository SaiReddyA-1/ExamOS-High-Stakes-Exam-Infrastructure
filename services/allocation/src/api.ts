import { fileURLToPath } from "node:url";
import type { BusDeps } from "@ph/platform";
import {
  assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger,
  registerInvariants, registerReset, runMigrations, startRelay, subscribeEvents,
} from "@ph/platform";
import { onApplicationConfirmed } from "./consumers/application-confirmed.js";
import { allocationSelfChecks } from "./invariants.js";
import { allocationReset } from "./reset.js";
import { startStaleRunSweeper } from "./usecases/sweep-runs.js";
import { adminRouter } from "./routes/admin.js";
import { controlRouter } from "./routes/control.js";
import { meRouter } from "./routes/me.js";

const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
registerInvariants(allocationSelfChecks(db));
registerReset(allocationReset(db));

const app = createApp({
  config, pool, db,
  routes: (a) => {
    a.use("/admin", adminRouter(db));
    a.use("/me", meRouter(db));
    if (config.CONTROL_API) a.use("/control", controlRouter(db));
  },
});
const deps = app.locals.busDeps as BusDeps;
// The whole broker topology exists before this process emits or consumes anything.
await assertTopology(deps);
startRelay(deps);
startStaleRunSweeper(db);
subscribeEvents(deps, [{ type: "application.confirmed", versions: [1] }], async (env) => {
  await onApplicationConfirmed(db, env);
});

const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

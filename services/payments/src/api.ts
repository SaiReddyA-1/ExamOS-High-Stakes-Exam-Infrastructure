import { fileURLToPath } from "node:url";
import type { BusDeps } from "@ph/platform";
import { assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger, runMigrations, startRelay, subscribeEvents } from "@ph/platform";
import { loadPaymentsConfig } from "./config.js";
import { onApplicationSubmitted, onObjectionCreated, onObjectionResolved } from "./consumers/orders.js";
import { createGatewayClient } from "./gateway-client.js";
import { registerPaymentsInvariants } from "./invariants.js";
import { startReconciler } from "./jobs/reconcile.js";
import { startRefundSender } from "./jobs/refunds.js";
import { adminRouter } from "./routes/admin.js";
import { gatewayRouter } from "./routes/gateway.js";
import { meOrdersRouter, ordersRouter } from "./routes/orders.js";

const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const settings = loadPaymentsConfig();
const { pool, db } = createDb(config.DATABASE_URL);

await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
registerPaymentsInvariants(db);

const gateway = createGatewayClient(settings.gatewayUrl, settings.gatewayTimeoutMs);
const deps = { db, gateway, config: settings };

const app = createApp({
  config,
  pool,
  db,
  routes: (a) => {
    a.use("/me", meOrdersRouter(db));
    a.use("/orders", ordersRouter(deps));
    a.use("/gateway", gatewayRouter(db, settings.callbackSecret));
    a.use("/admin", adminRouter(db));
  },
});

const bus = app.locals.busDeps as BusDeps;
await assertTopology(bus);
startRelay(bus);
// The whole row of the declared topology: application.submitted, objection.created, objection.resolved.
subscribeEvents(
  bus,
  [
    { type: "application.submitted", versions: [1] },
    { type: "objection.created", versions: [1] },
    { type: "objection.resolved", versions: [1] },
  ],
  async (env) => {
    if (env.type === "application.submitted") await onApplicationSubmitted(db, env, settings.examFeePaise);
    else if (env.type === "objection.created") await onObjectionCreated(db, env);
    else if (env.type === "objection.resolved") await onObjectionResolved(db, env);
  },
);
startReconciler(deps);
startRefundSender(deps);

const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

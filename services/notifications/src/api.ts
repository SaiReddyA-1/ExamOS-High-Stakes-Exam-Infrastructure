import { fileURLToPath } from "node:url";
import {
  assertTopology, closeBus, createApp, createDb, every, initPlatform, loadConfig, logger, registerInvariants, registerReset,
  runMigrations, startRelay, subscribeEvents, type BusDeps,
} from "@ph/platform";
import { loadNotifySettings } from "./config.js";
import { eventHandler } from "./consumers/events.js";
import { notificationChecks } from "./invariants.js";
import { notificationsReset } from "./reset.js";
import { adminRouter } from "./routes/admin.js";
import { meRouter } from "./routes/me.js";
import { vendorsRouter } from "./routes/vendors.js";
import { sweepOnce } from "./sweeper.js";
import { dispatchNew } from "./usecases/dispatch.js";
import { planDueRevisions } from "./usecases/plan-revision.js";
import { pollAccepted } from "./usecases/poll.js";
import { expireUnconfirmed } from "./usecases/timeouts.js";
import { createVendorClient } from "./vendor/client.js";

const config = loadConfig();
initPlatform(config);
const settings = loadNotifySettings();
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
const vendor = createVendorClient(
  { sms: settings.SIM_SMS_URL, whatsapp: settings.SIM_WHATSAPP_URL },
  settings.NOTIFY_VENDOR_TIMEOUT_MS,
);

registerInvariants(notificationChecks(db));
registerReset(notificationsReset());

const app = createApp({
  config,
  pool,
  db,
  routes: (a) => {
    a.use(vendorsRouter(db, settings.VENDOR_RECEIPT_KEY));
    a.use(meRouter(db));
    a.use(adminRouter(db));
  },
});
const bus = app.locals.busDeps as BusDeps;
await assertTopology(bus);
startRelay(bus);
// The whole notifications.events row: every type in it is handled (selection.changed is acknowledged until webhooks exist).
subscribeEvents(
  bus,
  [
    { type: "application.confirmed", versions: [1] },
    { type: "admitcard.issued", versions: [1] },
    { type: "result.revision.approved", versions: [1] },
    { type: "selection.changed", versions: [1] },
  ],
  eventHandler(db),
);

// Business-time ticks. Each run is one at a time and safe to repeat; the database decides what is due.
every("notifications.plan", settings.NOTIFY_TICK_MS, async () => void (await planDueRevisions(db, settings.NOTIFY_BATCH)));
every("notifications.dispatch", settings.NOTIFY_TICK_MS, async () => void (await dispatchNew(db, settings.NOTIFY_BATCH)));
every("notifications.timeouts", settings.NOTIFY_TICK_MS, async () => void (await expireUnconfirmed(db)));
every("notifications.poll", 2000, async () => void (await pollAccepted(db, vendor, settings.NOTIFY_POLL_AFTER_SECONDS)));
every("notifications.sweep", 15_000, () => sweepOnce(db, config, settings.NOTIFY_SWEEP_STALE_SECONDS));

const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

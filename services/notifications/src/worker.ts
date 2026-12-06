import { fileURLToPath } from "node:url";
import {
  assertTopology, buildBusDeps, closeBus, consumeJobs, createDb, crashPoint, initPlatform, loadConfig, logger, runMigrations, startRelay,
} from "@ph/platform";
import { loadNotifySettings } from "./config.js";
import { createBreaker } from "./domain/breaker.js";
import { handleSendJob } from "./jobs/send.js";
import { createVendorClient } from "./vendor/client.js";

const config = loadConfig();
initPlatform(config);
const settings = loadNotifySettings();
if (config.DATABASE_URL === undefined) throw new Error("DATABASE_URL is required");
const { pool, db } = createDb(config.DATABASE_URL);
await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));

const bus = buildBusDeps(config, pool, db);
await assertTopology(bus);
// Every worker also publishes the outbox, so events written here do not wait for the api container.
startRelay(bus);

const channel = settings.CHANNEL;
if (channel === "sms" || channel === "whatsapp") {
  const vendor = createVendorClient({ sms: settings.SIM_SMS_URL, whatsapp: settings.SIM_WHATSAPP_URL }, settings.NOTIFY_VENDOR_TIMEOUT_MS);
  const breaker = createBreaker(settings.NOTIFY_BREAKER_FAILURES, settings.NOTIFY_BREAKER_PAUSE_MS);
  consumeJobs(bus, channel === "sms" ? "notify.sms" : "notify.whatsapp", { prefetch: settings.NOTIFY_PREFETCH }, (env) =>
    handleSendJob({ db, settings, channel, vendor, breaker, crashPoint }, env),
  );
  logger.info({ channel, prefetch: settings.NOTIFY_PREFETCH }, "notification worker ready");
} else {
  // Department webhooks arrive in a later package; this process only keeps the outbox relay running.
  logger.info({ channel: channel ?? "none" }, "notification worker idle");
}

process.once("SIGTERM", () => {
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

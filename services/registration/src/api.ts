import { fileURLToPath } from "node:url";
import type { BusDeps } from "@ph/platform";
import {
  assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger, runMigrations, startRelay, storage, subscribeEvents,
} from "@ph/platform";
import { loadRegistrationConfig } from "./config.js";
import { onFeePaid } from "./consumers/fee-paid.js";
import { registerRegistrationReset } from "./reset.js";
import { seedStaff } from "./auth/staff.js";
import { applicationsRouter } from "./routes/applications.js";
import { authRouter } from "./routes/auth.js";
import { bulkControlRouter } from "./routes/control.js";
import { meRouter } from "./routes/me.js";
import { PHOTO_BUCKET } from "./photos.js";

const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const settings = loadRegistrationConfig();
const { pool, db } = createDb(config.DATABASE_URL);

await runMigrations(pool, fileURLToPath(new URL("../drizzle", import.meta.url)));
await storage.ensureBucket(PHOTO_BUCKET);
await seedStaff(db, settings.staff);
registerRegistrationReset(db, settings.staff);

const limiter = {
  failLimit: settings.loginFailLimit,
  windowSeconds: settings.loginWindowSeconds,
  ipFailLimit: settings.loginIpFailLimit,
  sprayAlertIds: settings.sprayAlertIds,
};

const app = createApp({
  config,
  pool,
  db,
  routes: (a) => {
    // One proxy (nginx) sits in front on the full stack, so req.ip is the client address.
    a.set("trust proxy", 1);
    a.use("/auth", authRouter(db, limiter));
    a.use("/applications", applicationsRouter(db));
    a.use("/me", meRouter(db));
    if (config.CONTROL_API) a.use("/control", bulkControlRouter(db));
  },
});

const deps = app.locals.busDeps as BusDeps;
await assertTopology(deps);
startRelay(deps);
subscribeEvents(deps, [{ type: "fee.paid", versions: [1] }], async (env) => {
  if (env.type === "fee.paid") await onFeePaid(db, env);
});

const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

import type { BusDeps } from "@ph/platform";
import { assertTopology, closeBus, createApp, createDb, initPlatform, loadConfig, logger } from "@ph/platform";

// No features yet: only the platform routes (/health, /ops, /control). Wave 1 adds migrations, routes, consumers and the relay.
const config = loadConfig();
initPlatform(config);
if (config.DATABASE_URL === undefined || config.PORT === undefined) throw new Error("DATABASE_URL and PORT are required");
const { pool, db } = createDb(config.DATABASE_URL);
const app = createApp({ config, pool, db });
// The whole broker topology exists before this process emits or consumes anything.
await assertTopology(app.locals.busDeps as BusDeps);
const port = config.PORT;
const server = app.listen(port, () => logger.info({ port }, "listening"));

process.once("SIGTERM", () => {
  server.close();
  void closeBus().finally(() => void pool.end().finally(() => process.exit(0)));
});

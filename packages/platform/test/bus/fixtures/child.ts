// A relay or a consumer in its own process, so a test can kill it with SIGKILL at a crash point.
// B1_MODE: relay | consumer. B1_SCHEMA, B1_SERVICE: as in the test. B1_TYPE: event type to consume.
// B1_CRASH_AT: crash point name that kills this process (empty: never).
import { sql } from "drizzle-orm";
import { z } from "zod";
import { subscribeEvents } from "../../../src/consume.js";
import { handleOnce } from "../../../src/inbox.js";
import { startRelay } from "../../../src/relay.js";
import { createTestDeps } from "../helpers.js";

const env = z
  .object({
    B1_MODE: z.enum(["relay", "consumer"]),
    B1_SCHEMA: z.string().min(1),
    B1_SERVICE: z.string().min(1),
    B1_TYPE: z.string().default(""),
    B1_CRASH_AT: z.string().default(""),
  })
  .parse(process.env);

const deps = createTestDeps({
  schema: env.B1_SCHEMA,
  serviceName: env.B1_SERVICE,
  crashPoint: async (name) => {
    if (name === env.B1_CRASH_AT) {
      process.stdout.write(`crash at ${name}\n`);
      process.kill(process.pid, "SIGKILL");
    }
  },
});

if (env.B1_MODE === "relay") {
  startRelay(deps);
} else {
  subscribeEvents(deps, [{ type: env.B1_TYPE, versions: [1] }], async (e) => {
    const result = await handleOnce(deps.db, `${env.B1_SERVICE}.effects`, e, async (tx) => {
      await tx.execute(sql`insert into b1_effects (event_id, note, pid) values (${e.id}, 'applied', ${process.pid})`);
    });
    await deps.pool.query("insert into b1_results (event_id, result, pid) values ($1, $2, $3)", [e.id, result, process.pid]);
  });
}
process.stdout.write("ready\n");

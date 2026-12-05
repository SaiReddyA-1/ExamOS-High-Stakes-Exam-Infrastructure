// A relay or a consumer in its own process, so a test can kill it with SIGKILL at a crash point.
// B1_MODE: relay | consumer. B1_SCHEMA, B1_SERVICE: as in the test. B1_TYPE: event types to consume (comma separated).
// B1_CRASH_AT: crash point name that kills this process (empty: never).
// B1_POISON_TYPE: a delivery of this type kills the process inside the handler, before anything commits.
// B1_PREFETCH: events prefetch. B1_INFLIGHT=1: in-flight marks in the slot's Redis, as services have them.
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
    B1_POISON_TYPE: z.string().default(""),
    B1_PREFETCH: z.coerce.number().int().positive().optional(),
    B1_INFLIGHT: z.enum(["0", "1"]).default("0"),
  })
  .parse(process.env);

const deps = createTestDeps({
  schema: env.B1_SCHEMA,
  serviceName: env.B1_SERVICE,
  inflight: env.B1_INFLIGHT === "1",
  ...(env.B1_PREFETCH === undefined ? {} : { eventsPrefetch: env.B1_PREFETCH }),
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
  const types = env.B1_TYPE.split(",").filter((t) => t.length > 0);
  subscribeEvents(deps, types.map((type) => ({ type, versions: [1] })), async (e) => {
    if (e.type === env.B1_POISON_TYPE) {
      await deps.pool.query("insert into b1_results (event_id, result, pid) values ($1, 'poison-started', $2)", [e.id, process.pid]);
      process.kill(process.pid, "SIGKILL");
    }
    const result = await handleOnce(deps.db, `${env.B1_SERVICE}.effects`, e, async (tx) => {
      await tx.execute(sql`insert into b1_effects (event_id, note, pid) values (${e.id}, 'applied', ${process.pid})`);
    });
    await deps.pool.query("insert into b1_results (event_id, result, pid) values ($1, $2, $3)", [e.id, result, process.pid]);
  });
}
process.stdout.write("ready\n");

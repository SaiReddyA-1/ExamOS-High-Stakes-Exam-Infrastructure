import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import type { Envelope } from "@ph/contracts";
import { createApp, crashPoint, emit, loadConfig, type BusDeps } from "../../src/index.js";

const env = {
  SERVICE_NAME: "registration",
  RABBITMQ_URL: "amqp://ph:pw@localhost:25672/s3",
  REDIS_URL: "redis://localhost:26379/3",
  S3_ENDPOINT: "http://localhost:28333",
  S3_ACCESS_KEY: "k",
  S3_SECRET_KEY: "s",
  JWT_SECRET: "j",
};

// No query runs while the app is built, so placeholders are enough here.
const pool = {} as pg.Pool;
const db = {} as NodePgDatabase;

describe("createApp wires the bus hooks", () => {
  it("passes crashPoint and RETRY_TEST_TIER into BusDeps", () => {
    const app = createApp({ config: loadConfig({ ...env, RETRY_TEST_TIER: "1" }), pool, db });
    const deps = app.locals.busDeps as BusDeps;
    expect(deps.crashPoint).toBe(crashPoint);
    expect(deps.retryTestTier).toBe(true);
    const plain = createApp({ config: loadConfig(env), pool, db });
    expect((plain.locals.busDeps as BusDeps).retryTestTier).toBe(false);
  });

  it("configures the outbox, so a route can emit without starting a relay or consumer first", async () => {
    createApp({ config: loadConfig({ ...env, SERVICE_NAME: "payments" }), pool, db });
    const seen: SQL[] = [];
    await emit({ execute: async (q: SQL) => seen.push(q) }, "test.wiring.done", 1, "subject-1", { any: 1 });
    expect(seen).toHaveLength(1);
    const { params } = new PgDialect().sqlToQuery(seen[0]!);
    const envelope = JSON.parse(String(params.find((p) => typeof p === "string" && p.startsWith("{")))) as Envelope;
    expect(envelope.producer).toBe("payments");
    expect(envelope.type).toBe("test.wiring.done");
  });
});

import { describe, expect, it } from "vitest";
import { createDb, loadConfig } from "../../src/index.js";

const good = {
  SERVICE_NAME: "registration",
  RABBITMQ_URL: "amqp://ph:pw@localhost:25672/s3",
  REDIS_URL: "redis://localhost:26379/3",
  S3_ENDPOINT: "http://localhost:28333",
  S3_ACCESS_KEY: "k",
  S3_SECRET_KEY: "s",
  JWT_SECRET: "j",
};

describe("loadConfig", () => {
  it("accepts a complete environment and applies the documented defaults", () => {
    const c = loadConfig(good);
    expect(c.DB_POOL_MAX).toBe(5);
    expect(c.S3_BUCKET_PREFIX).toBe("");
    expect(c.S3_REGION).toBe("us-east-1");
    expect(c.S3_FORCE_PATH_STYLE).toBe(true);
    expect(c.CONTROL_API).toBe(false);
    expect(c.CLOCK_MODE).toBe("system");
    expect(c.EVENTS_PREFETCH).toBe(4);
    expect(c.DB_CONNECT_TIMEOUT_MS).toBe(5_000);
    expect(c.DB_STATEMENT_TIMEOUT_MS).toBe(30_000);
    expect(c.DB_IDLE_TX_TIMEOUT_MS).toBe(60_000);
    expect(c.S3_CONNECT_TIMEOUT_MS).toBe(3_000);
    expect(c.S3_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it("reads EVENTS_PREFETCH and the timeouts, and refuses nonsense", () => {
    const c = loadConfig({ ...good, EVENTS_PREFETCH: "20", DB_STATEMENT_TIMEOUT_MS: "0" });
    expect(c.EVENTS_PREFETCH).toBe(20);
    expect(c.DB_STATEMENT_TIMEOUT_MS).toBe(0);
    expect(() => loadConfig({ ...good, EVENTS_PREFETCH: "0" })).toThrowError(/EVENTS_PREFETCH/);
    expect(() => loadConfig({ ...good, DB_CONNECT_TIMEOUT_MS: "soon" })).toThrowError(/DB_CONNECT_TIMEOUT_MS/);
  });

  it.each(Object.keys(good))("rejects a missing %s and does not print values", (name) => {
    const env: Record<string, string> = { ...good };
    delete env[name];
    expect(() => loadConfig(env)).toThrowError(new RegExp(name));
    try {
      loadConfig(env);
    } catch (err) {
      expect(String(err)).not.toContain("pw@");
    }
  });

  it("reads the vhost and the redis db from the URLs", () => {
    const c = loadConfig(good);
    expect(c.RABBITMQ_VHOST).toBe("s3");
    expect(c.REDIS_DB).toBe(3);
    const root = loadConfig({ ...good, RABBITMQ_URL: "amqp://ph:pw@localhost:5672", REDIS_URL: "redis://localhost:6379" });
    expect(root.RABBITMQ_VHOST).toBe("/");
    expect(root.REDIS_DB).toBe(0);
  });

  it("derives the management URL from the broker URL and keeps credentials out of the base", () => {
    const c = loadConfig(good);
    expect(c.MGMT_BASE_URL).toBe("http://localhost:15672");
    expect(c.MGMT_AUTH).toBe(`Basic ${Buffer.from("ph:pw").toString("base64")}`);
    const explicit = loadConfig({ ...good, RABBITMQ_MGMT_URL: "http://u:p@localhost:25673" });
    expect(explicit.MGMT_BASE_URL).toBe("http://localhost:25673");
  });

  it("parses the pool size and rejects nonsense", () => {
    expect(loadConfig({ ...good, DB_POOL_MAX: "3" }).DB_POOL_MAX).toBe(3);
    expect(() => loadConfig({ ...good, DB_POOL_MAX: "abc" })).toThrow();
    expect(() => loadConfig({ ...good, CLOCK_MODE: "fast" })).toThrow();
  });
});

describe("createDb", () => {
  it("uses a pool of at most 5 by default and idle timeout of 10 s", async () => {
    const { pool } = createDb("postgres://u:p@localhost:1/none");
    expect(pool.options.max).toBe(5);
    expect(pool.options.idleTimeoutMillis).toBe(10_000);
    await pool.end();
  });
});

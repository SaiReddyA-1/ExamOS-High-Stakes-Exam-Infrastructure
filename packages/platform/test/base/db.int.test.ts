import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, loadConfig, runMigrations, setDbTimeouts } from "../../src/index.js";

const config = loadConfig();
const { pool } = createDb(config.DATABASE_URL ?? "");
let folder: string;

beforeAll(async () => {
  // a hand-made migration folder in the shape drizzle-kit writes
  folder = mkdtempSync(join(tmpdir(), "ph-migrations-"));
  mkdirSync(join(folder, "meta"));
  writeFileSync(join(folder, "0000_b2_test.sql"), "CREATE TABLE b2_migrated (id int PRIMARY KEY);\n");
  writeFileSync(
    join(folder, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "postgresql", entries: [{ idx: 0, version: "7", when: 1700000000000, tag: "0000_b2_test", breakpoints: true }] }),
  );
  await pool.query("DROP TABLE IF EXISTS b2_migrated");
  await pool.query("DROP TABLE IF EXISTS drizzle.__drizzle_migrations");
});

afterAll(async () => {
  await pool.query("DROP TABLE IF EXISTS b2_migrated");
  await pool.query("DROP TABLE IF EXISTS drizzle.__drizzle_migrations");
  await pool.end();
  rmSync(folder, { recursive: true, force: true });
});

describe("db", () => {
  it("has a pool of at most DB_POOL_MAX (5)", () => {
    expect(pool.options.max).toBe(5);
    expect(config.DB_POOL_MAX).toBe(5);
  });

  it("runs migrations once even when several replicas start together", async () => {
    await Promise.all([1, 2, 3].map(() => runMigrations(pool, folder)));
    const { rows } = await pool.query("SELECT count(*) AS n FROM drizzle.__drizzle_migrations");
    expect(rows[0]?.n).toBe("1");
    await runMigrations(pool, folder);
    expect((await pool.query("SELECT count(*) AS n FROM b2_migrated")).rows[0]?.n).toBe("0");
  });

  it("survives an idle client error without crashing the process", async () => {
    const client = await pool.connect();
    client.release();
    client.emit("error", new Error("simulated connection loss"));
    expect((await pool.query("SELECT 1 AS ok")).rows[0]?.ok).toBe(1);
  });
});

describe("pool timeouts", () => {
  it("ends a statement that runs past the statement timeout, and lets a job raise it locally", async () => {
    setDbTimeouts({ connectMs: 5_000, statementMs: 300, idleInTransactionMs: 60_000 });
    const short = createDb(config.DATABASE_URL ?? "", 2);
    try {
      await expect(short.pool.query("SELECT pg_sleep(2)")).rejects.toMatchObject({ code: "57014" });
      const client = await short.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = 5000");
        await client.query("SELECT pg_sleep(0.5)");
        await client.query("COMMIT");
      } finally {
        client.release();
      }
    } finally {
      await short.pool.end();
      setDbTimeouts({ connectMs: 5_000, statementMs: 30_000, idleInTransactionMs: 60_000 });
    }
  });

  it("gives up waiting for a connection after the connect timeout instead of waiting forever", async () => {
    setDbTimeouts({ connectMs: 300, statementMs: 30_000, idleInTransactionMs: 60_000 });
    const tiny = createDb(config.DATABASE_URL ?? "", 1);
    const held = await tiny.pool.connect();
    try {
      await expect(tiny.pool.query("SELECT 1")).rejects.toThrow(/timeout exceeded when trying to connect/);
    } finally {
      held.release();
      await tiny.pool.end();
      setDbTimeouts({ connectMs: 5_000, statementMs: 30_000, idleInTransactionMs: 60_000 });
    }
  });

  it("runs migrations even when the session statement timeout is short", async () => {
    setDbTimeouts({ connectMs: 5_000, statementMs: 50, idleInTransactionMs: 60_000 });
    const short = createDb(config.DATABASE_URL ?? "", 1);
    try {
      await runMigrations(short.pool, folder);
      const { rows } = await short.pool.query<{ statement_timeout: string }>("SHOW statement_timeout");
      expect(rows[0]?.statement_timeout).toBe("50ms");
    } finally {
      await short.pool.end();
      setDbTimeouts({ connectMs: 5_000, statementMs: 30_000, idleInTransactionMs: 60_000 });
    }
  });
});

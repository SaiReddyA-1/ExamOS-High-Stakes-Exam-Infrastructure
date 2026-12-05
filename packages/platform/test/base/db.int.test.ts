import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, loadConfig, runMigrations } from "../../src/index.js";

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

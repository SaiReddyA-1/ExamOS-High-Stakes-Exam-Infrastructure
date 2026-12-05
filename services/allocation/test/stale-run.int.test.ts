// Audit C2: a run stuck in running is failed by the sweeper and the one-active-run index is freed.
// A run whose row a live worker holds locked is left alone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clock, configureOutbox, createDb, currentTraceId } from "@ph/platform";
import { call, pool, reset } from "./helpers.js";
import { sweepStaleRuns } from "../src/usecases/sweep-runs.js";

const { pool: dbPool, db } = createDb(process.env.DATABASE_URL as string, 4);
const insertRunning = (id: string, ageSeconds: number) =>
  pool.query(
    `insert into runs (run_id, kind, seed, status, attempts, claimed_at, trace_id, created_at)
     values ($1, 'full', 0, 'running', 1, now() - make_interval(secs => $2), 't', now())`,
    [id, ageSeconds],
  );

beforeAll(async () => {
  configureOutbox({ serviceName: "allocation-test", now: () => clock.now(), currentTraceId });
  await reset();
});

afterAll(async () => {
  await dbPool.end();
  await pool.end();
});

describe("stale run sweeper", () => {
  const id = "00000000-0000-4000-8000-0000000000a1";

  it("leaves a recent running run alone", async () => {
    await insertRunning(id, 10);
    expect(await sweepStaleRuns(db, 60)).toEqual([]);
    expect((await pool.query("select status from runs where run_id = $1", [id])).rows[0].status).toBe("running");
  });

  it("leaves an old run alone while a live worker holds its row", async () => {
    await pool.query("update runs set claimed_at = now() - interval '1 hour' where run_id = $1", [id]);
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select 1 from runs where run_id = $1 for update", [id]);
      expect(await sweepStaleRuns(db, 60)).toEqual([]);
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  });

  it("while it is stuck every new run is refused, then the sweeper fails it and runs work again", async () => {
    const blocked = await call<{ error: { code: string } }>("POST", "/admin/allocation/runs", { seed: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("RUN_IN_PROGRESS");
    expect(await sweepStaleRuns(db, 60)).toEqual([id]);
    const row = (await pool.query("select status, error from runs where run_id = $1", [id])).rows[0];
    expect(row.status).toBe("failed");
    expect(row.error).toContain("stale");
    const alert = await pool.query("select 1 from outbox where routing_key like 'ops.alert%' and envelope #>> '{payload,code}' = 'ALLOCATION_RUN_FAILED'");
    expect(alert.rowCount).toBeGreaterThan(0);
    const again = await call("POST", "/admin/allocation/runs", { seed: 1 });
    expect(again.status).toBe(202);
  });
});

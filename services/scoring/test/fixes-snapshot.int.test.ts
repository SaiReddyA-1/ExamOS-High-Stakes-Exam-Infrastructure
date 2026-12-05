import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { computeEntries } from "../src/usecases/entries.js";
import { api, connectBroker, waitFor } from "./helpers.js";
import { closeIntakes, draftRevision, finalKey, setupWorld, world, type Broker } from "./fixes-world.js";

const { pool } = world();
let broker: Broker;

beforeAll(async () => {
  broker = await connectBroker();
  await setupWorld(broker, pool, { closeIntake: false });
});

afterAll(async () => {
  await broker.close();
  await pool.end();
});

const SHIFT_NS = 727100; // services/scoring/src/db/locks.ts

describe("item 4: normalise and build read one consistent set of scores (INV5)", () => {
  it("normalise waits for a sheet.read that holds the shift lock, and does not use a half-written set", async () => {
    for (const s of ["S1", "S2", "S3"] as const) await finalKey(s, 1, s === "S1" ? [1] : []);
    await waitFor("all final rescore runs completed", async () =>
      (await pool.query("select count(*)::int as n from rescore_runs where status = 'completed' and key_version = 2")).rows[0].n === 3);
    // A sheet.read in flight: it holds the shared shift lock until it commits.
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock_shared($1, hashtext('S1'))", [SHIFT_NS]);
      await closeIntakes(broker);
      await new Promise((r) => setTimeout(r, 4_000));
      const during = await pool.query("select (select count(*)::int from normalised_marks) as marks, (select count(*)::int from normalisation_versions) as versions");
      expect(during.rows[0]).toEqual({ marks: 0, versions: 0 });
    } finally {
      await holder.query("commit");
      holder.release();
    }
    const rev = await draftRevision(1);
    expect(rev.entryCount).toBe(6);
  });

  it("a build refuses scores that changed after they were normalised, instead of mixing the two", async () => {
    const db = drizzle(pool);
    const head = (await pool.query("select normalisation_version as v, key_versions as kv from result_revisions where revision_no = 1")).rows[0];
    const plan = { revisionNo: 2, kind: "final" as const, keyVersions: head.kv, normalisationVersion: head.v as number, baseRevision: null };
    const before = await computeEntries(db, plan);
    expect(before).toHaveLength(6);
    await pool.query("update scores set raw = raw + 1 where sheet_id = (select sheet_id from normalised_marks limit 1) and key_version = 2");
    await expect(computeEntries(db, plan)).rejects.toThrow(/changed after normalisation/);
    expect((await api("GET", "/admin/revisions/1")).status).toBe(200);
  });
});

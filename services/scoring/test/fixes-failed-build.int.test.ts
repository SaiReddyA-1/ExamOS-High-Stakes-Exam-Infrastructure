import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Envelope } from "@ph/contracts";
import { jobHandler } from "../src/jobs/index.js";
import { api, candidateId, connectBroker, waitFor } from "./helpers.js";
import { draftRevision, finalKey, setupWorld, world, type Broker } from "./fixes-world.js";

const { pool } = world();
let broker: Broker;

beforeAll(async () => {
  broker = await connectBroker();
  await setupWorld(broker, pool);
});

afterAll(async () => {
  await broker.close();
  await pool.end();
});

const status = async (no: number): Promise<string | undefined> =>
  (await pool.query<{ status: string }>("select status from result_revisions where revision_no = $1", [no])).rows[0]?.status;

describe("item 2: a build that fails for good ends as failed and blocks nothing", () => {
  let runId = "";
  let saved: { candidate_id: string; dob: string; post_prefs: string[] } | undefined;

  it("a final build without a date of birth fails 5 times and the revision becomes failed", async () => {
    // The date of birth is a retryable prerequisite of the rank; losing it for good is the failure to provoke.
    saved = (await pool.query("select candidate_id, dob::text as dob, post_prefs from candidates where candidate_id = $1", [candidateId(1)])).rows[0];
    await pool.query("delete from candidates where candidate_id = $1", [candidateId(1)]);
    for (const [shift, v] of [["S1", 1], ["S2", 1], ["S3", 1]] as const) await finalKey(shift, v, []);
    runId = await waitFor("the final run's build step to have a revision row", async () =>
      (await pool.query<{ pipeline_run_id: string }>("select pipeline_run_id from result_revisions where kind = 'final'")).rows[0]?.pipeline_run_id);
    const handler = jobHandler(drizzle(pool));
    const env = { payload: { kind: "build_revision", pipelineRunId: runId, kindOfRevision: "final", reason: "final keys" } } as unknown as Envelope;
    for (let i = 0; i < 6; i++) {
      const step = (await pool.query("select status from pipeline_steps where run_id = $1 and step = 'build_revision'", [runId])).rows[0];
      if (step?.status === "failed") break;
      await handler(env).catch(() => undefined);
    }
    expect((await pool.query("select status from pipeline_steps where run_id = $1 and step = 'build_revision'", [runId])).rows[0]?.status).toBe("failed");
    expect(await status(1)).toBe("failed");
    expect((await api("GET", "/admin/revisions/1")).status).toBe(404);
    expect((await api<{ items: unknown[] }>("GET", "/admin/revisions")).body.items).toHaveLength(0);
  });

  it("a later revision is built at once (a failed row does not block the numbering)", async () => {
    expect((await api("POST", "/admin/revisions", { kind: "provisional", reason: "provisional result" })).status).toBe(202);
    const rev = await draftRevision(2);
    expect(rev.entryCount).toBe(6);
  });

  it("retrying the failed run reopens its own revision and builds it", async () => {
    await pool.query("insert into candidates (candidate_id, dob, post_prefs) values ($1, $2, $3)", [saved?.candidate_id, saved?.dob, saved?.post_prefs]);
    expect((await api("POST", `/admin/pipeline/${runId}/retry`, {})).status).toBe(202);
    const rev = await draftRevision(1);
    expect(rev.kind).toBe("final");
    expect(rev.entryCount).toBe(6);
  });
});

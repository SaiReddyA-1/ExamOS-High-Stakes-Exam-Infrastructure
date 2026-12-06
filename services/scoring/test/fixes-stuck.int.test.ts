import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, connectBroker, waitFor } from "./helpers.js";
import { SHIFTS, TOTAL, finalKey, setupWorld, sheetIdOf, world, type Broker } from "./fixes-world.js";
import { sheetSetHash } from "../src/domain/sheet-set.js";

const { pool } = world();
let broker: Broker;

beforeAll(async () => {
  broker = await connectBroker();
});

afterAll(async () => {
  await broker.close();
  await pool.end();
});

const alerts = async (code: string): Promise<number> =>
  (await pool.query("select count(*)::int as n from outbox where envelope->>'type' = 'ops.alert' and envelope->'payload'->>'code' = $1", [code])).rows[0].n;

const stepOf = async (name: string) =>
  (await pool.query("select s.status, s.error, r.status as run from pipeline_steps s join pipeline_runs r on r.id = s.run_id where s.step = $1", [name])).rows[0];

/** Closes the intakes; `promised` overrides how many sheets a shift's closed intake promises. */
async function closeWith(promised: Partial<Record<string, number>>): Promise<void> {
  for (const shift of SHIFTS) {
    const ids = Array.from({ length: TOTAL }, (_, i) => i + 1).filter((n) => Math.floor((n - 1) / 2) === SHIFTS.indexOf(shift)).map(sheetIdOf);
    const count = promised[shift] ?? ids.length;
    await broker.publishEvent("intake.closed", shift, { shiftId: shift, scoreableSheets: count, sheetSetHash: count === ids.length ? sheetSetHash(ids) : "f".repeat(64) });
  }
}

async function finalKeysRescored(): Promise<void> {
  for (const s of SHIFTS) await finalKey(s, 1, []);
  await waitFor("final rescore runs", async () =>
    (await pool.query("select count(*)::int as n from rescore_runs where status = 'completed' and key_version = 2")).rows[0].n === 3);
}

describe("item 5: a step that waits past its limit fails with an alert", () => {
  it("a sheet that is still missing keeps the step waiting, then the limit fails it and raises one alert", async () => {
    await setupWorld(broker, pool, { closeIntake: false });
    await finalKeysRescored();
    await closeWith({ S2: 3 }); // the closed intake promises 3 sheets, scoring holds 2: it may still arrive
    await waitFor("normalise waiting", async () => (await stepOf("normalise"))?.status === "waiting");
    expect((await stepOf("normalise")).error).toContain("S2: 2 responses, intake closed with 3");
    await new Promise((r) => setTimeout(r, 7_000));
    expect((await stepOf("normalise")).status).toBe("waiting"); // within the limit: still waiting
    expect(await alerts("PIPELINE_STEP_WAITING")).toBe(0);
    await pool.query("update pipeline_steps set waiting_since = now() - interval '3 hours' where step = 'normalise'");
    await waitFor("normalise failed", async () => (await stepOf("normalise"))?.status === "failed");
    expect((await stepOf("normalise")).run).toBe("failed");
    expect((await stepOf("normalise")).error).toContain("gave up waiting");
    expect(await alerts("PIPELINE_STEP_WAITING")).toBe(1);
    await new Promise((r) => setTimeout(r, 7_000)); // no loop: still one alert
    expect(await alerts("PIPELINE_STEP_WAITING")).toBe(1);
  });

  it("more sheets than the closed intake promised can never heal: failed at once", async () => {
    await setupWorld(broker, pool, { closeIntake: false });
    await finalKeysRescored();
    await closeWith({ S3: 1 });
    await waitFor("normalise failed", async () => (await stepOf("normalise"))?.status === "failed");
    expect((await stepOf("normalise")).error).toContain("more sheets arrived than the closed intake promised");
    expect(await alerts("PIPELINE_STEP_WAITING")).toBe(1);
    const view = (await api<{ items: { trigger: string; status: string; steps: { step: string; status: string }[] }[] }>("GET", "/admin/pipeline")).body.items;
    expect(view.find((r) => r.trigger.startsWith("final keys"))?.steps.find((s) => s.step === "normalise")?.status).toBe("failed");
  });
});

describe("item 5: a chunk that keeps getting lost is failed with an alert instead of looping", () => {
  it("re-enqueues a lost chunk (counting it), and gives up past the cap", async () => {
    await setupWorld(broker, pool, { closeIntake: false });
    await finalKeysRescored(); // the v1 runs were cut before any sheet existed (no chunks); v2 runs have one chunk each
    const runs = (await pool.query("select run_id, shift_id from rescore_runs where key_version = 2 order by shift_id")).rows as { run_id: string; shift_id: string }[];
    const lose = async (runId: string, sweeps: number) => {
      await pool.query("update rescore_chunks set status = 'pending', sweeps = $2, enqueued_at = now() - interval '1 hour', started_at = now() - interval '1 hour' where run_id = $1", [runId, sweeps]);
      await pool.query("update rescore_runs set status = 'running', done_chunks = 0 where run_id = $1", [runId]);
    };
    await lose(runs[1]!.run_id, 0);
    await lose(runs[0]!.run_id, 5);
    await waitFor("poison chunk failed", async () =>
      (await pool.query("select status from rescore_chunks where run_id = $1", [runs[0]!.run_id])).rows[0].status === "failed");
    expect((await pool.query("select status from rescore_runs where run_id = $1", [runs[0]!.run_id])).rows[0].status).toBe("failed");
    expect(await alerts("RESCORE_CHUNK_STUCK")).toBe(1);
    // The other chunk was lost once: swept (counted) and processed.
    await waitFor("swept chunk done", async () =>
      (await pool.query("select status, sweeps from rescore_chunks where run_id = $1", [runs[1]!.run_id])).rows[0].status === "done");
    expect((await pool.query("select sweeps from rescore_chunks where run_id = $1", [runs[1]!.run_id])).rows[0].sweeps).toBe(1);
    await new Promise((r) => setTimeout(r, 7_000));
    expect(await alerts("RESCORE_CHUNK_STUCK")).toBe(1); // not looping
    const view = (await api<{ items: { id: string; status: string }[] }>("GET", "/admin/pipeline")).body.items;
    expect(view.find((r) => r.id === runs[0]!.run_id)?.status).toBe("failed");
  });

  it("the retry endpoint puts a failed run back and it completes", async () => {
    const run = (await pool.query("select run_id from rescore_runs where status = 'failed'")).rows[0] as { run_id: string };
    expect((await api("POST", `/admin/pipeline/${run.run_id}/retry`, {})).status).toBe(202);
    await waitFor("run completed", async () => (await pool.query("select status from rescore_runs where run_id = $1", [run.run_id])).rows[0].status === "completed");
  });
});

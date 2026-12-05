// The 900,000 timing (PLAN G scenario 2 at --scale full): synthetic load, a dry-run full run
// (assignments and hashes written, only allocation.completed emitted), an identical rerun, verify.
// Not part of test:int (it takes minutes); run with npm run test:scale -w @ph/allocation.
import { afterAll, describe, expect, it } from "vitest";
import { call, count, pool, reset, waitRun, type RunReply } from "./helpers.js";

const APPLICANTS = 900_000;
const CENTRES = 1_500;

afterAll(async () => {
  await pool.end();
});

describe("900,000 applicants, dry run", () => {
  let first: RunReply;

  it("loads the synthetic population", async () => {
    await reset();
    const r = await call<{ applicants: number; seats: number; durationMs: number }>("POST", "/control/synthetic-load", { applicants: APPLICANTS, centres: CENTRES, seed: 42, dryRun: true });
    expect(r.status).toBe(200);
    console.info(`synthetic load: ${r.body.applicants} applicants, ${r.body.seats} seats in ${r.body.durationMs} ms`);
    expect(await count("select count(*) from applicants")).toBe(APPLICANTS);
  });

  it("allocates everyone without overfill and emits only allocation.completed", async () => {
    const t0 = performance.now();
    const started = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: 42 });
    expect(started.status).toBe(202);
    first = await waitRun(started.body.runId, 1_800_000);
    console.info(`full dry run of ${APPLICANTS}: ${first.durationMs} ms in the worker, ${Math.round(performance.now() - t0)} ms end to end, assigned ${first.assigned}, unplaced ${first.unplaced}`);
    expect(first.status).toBe("completed");
    expect(first.assigned + first.unplaced).toBe(APPLICANTS);
    expect(await count("select count(*) from outbox where routing_key = 'seat.assigned.v1'")).toBe(0);
    expect(await count("select count(*) from outbox where routing_key = 'allocation.completed.v1'")).toBe(1);
    expect(await count(`select count(*) from (select 1 from assignments where status = 'active' group by centre_id, shift_id, seat_no having count(*) > 1) d`)).toBe(0);
    expect(await count(`select count(*) from assignments a join applicants p using (candidate_id)
                        where a.status = 'active' and ((p.need_scribe and a.seat_type <> 'scribe') or (p.need_ground and a.seat_type not in ('ground', 'scribe')))`)).toBe(0);
  });

  it("an identical rerun gives the same hash, writes nothing, and verify matches", async () => {
    const t0 = performance.now();
    const started = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: 42 });
    const again = await waitRun(started.body.runId, 1_800_000);
    console.info(`rerun of ${APPLICANTS}: ${again.durationMs} ms in the worker, ${Math.round(performance.now() - t0)} ms end to end, written ${again.written}`);
    expect(again.resultHash).toBe(first.resultHash);
    expect(again.written).toBe(0);
    const t1 = performance.now();
    const v = await call<{ match: boolean }>("POST", "/admin/allocation/verify");
    console.info(`verify of ${APPLICANTS}: ${Math.round(performance.now() - t1)} ms, match ${v.body.match}`);
    expect(v.body.match).toBe(true);
  });
});

// Scenario 2 on the slot: 20,000 applicants arrive as application.confirmed events, centres with
// tight capacity, a full run, an identical rerun, verify, the export, constraints and self-checks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call, candidateToken, centresPerDistrict, CONTROLLER, count, exportAll, hashOf, pool, publishApplicants, reset, waitFor, waitRun,
  type ExportItem, type RunReply, type Seeded,
} from "./helpers.js";

const N = 20_000;
const SEED = 42;
// 30 centres x 3 shifts x 206 seats = 18,540 seats for 20,000 applicants: 17,100 general for about
// 18,800 general candidates, 1,080 ground for about 1,000, 360 scribe for about 200. Too tight on
// purpose, so some general candidates are unplaced and the unplaced path is exercised. The leftover
// ground and scribe seats go to general candidates (decision D-30), so every seat ends up used.
const CAP = { general: 190, ground: 12, scribe: 4 };
const centres = centresPerDistrict(CAP);

let seeded: Seeded[] = [];
let first: RunReply;
let firstExport: ExportItem[] = [];

beforeAll(async () => {
  await reset();
  const t0 = performance.now();
  seeded = await publishApplicants(N, SEED);
  await waitFor("applicants projected", async () => ((await count("select count(*) from applicants")) === N ? true : undefined), 600_000, 1000);
  console.info(`projected ${N} applicants from events in ${Math.round(performance.now() - t0)} ms`);
}, 900_000);

afterAll(async () => {
  await pool.end();
});

describe("scenario 2 at 20,000", () => {
  it("accepts centres as seat rows", async () => {
    const r = await call<{ centres: unknown[] }>("PUT", "/admin/centres", { centres });
    expect(r.status).toBe(200);
    expect(r.body.centres).toHaveLength(30);
    expect(await count("select count(*) from seats")).toBe(30 * 3 * 206);
  });

  it("runs once, places or lists every applicant, and stores matching hashes", async () => {
    const t0 = performance.now();
    const started = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: SEED });
    expect(started.status).toBe(202);
    first = await waitRun(started.body.runId);
    console.info(`full run of ${N}: ${first.durationMs} ms in the worker, ${Math.round(performance.now() - t0)} ms end to end`);
    expect(first.status).toBe("completed");
    expect(first.assigned + first.unplaced).toBe(N);
    expect(first.unplaced).toBeGreaterThan(0);
    // Nobody is unplaced while a seat is free: every seat is taken (every need was met).
    expect(first.assigned).toBe(30 * 3 * 206);
    expect(first.written).toBe(first.assigned);
    firstExport = (await exportAll<ExportItem>("/admin/allocation/assignments")).items;
    expect(hashOf(firstExport)).toBe(first.resultHash);
  });

  it("export pages return every active assignment exactly once", async () => {
    const { items, pages } = await exportAll<ExportItem>("/admin/allocation/assignments", 3000);
    expect(pages).toBeGreaterThan(1);
    expect(items).toHaveLength(first.assigned);
    expect(new Set(items.map((i) => i.candidateId)).size).toBe(items.length);
    const sorted = [...items].sort((a, b) => (a.candidateId < b.candidateId ? -1 : 1));
    expect(items.map((i) => i.candidateId)).toEqual(sorted.map((i) => i.candidateId));
    const unplaced = (await exportAll<{ candidateId: string }>("/admin/allocation/unplaced")).items;
    expect(unplaced).toHaveLength(first.unplaced);
    const all = new Set([...items.map((i) => i.candidateId), ...unplaced.map((u) => u.candidateId)]);
    expect(all.size).toBe(N);
  });

  it("never overfills a centre, shift or seat type, and meets every accessibility need", () => {
    const used = new Map<string, number>();
    const seats = new Set<string>();
    for (const a of firstExport) {
      const k = `${a.centreId}|${a.shiftId}|${a.seatType}`;
      used.set(k, (used.get(k) ?? 0) + 1);
      seats.add(`${a.centreId}|${a.shiftId}|${a.seatNo}`);
    }
    expect(seats.size).toBe(firstExport.length);
    for (const [k, n] of used) expect(n, k).toBeLessThanOrEqual(CAP[k.split("|")[2] as keyof typeof CAP]);
    const byId = new Map(firstExport.map((a) => [a.candidateId, a]));
    let needs = 0;
    for (const s of seeded) {
      const a = byId.get(s.candidateId);
      if (!a || !(s.needGround || s.needScribe)) continue;
      needs += 1;
      if (s.needScribe) expect(a.seatType).toBe("scribe");
      else expect(["ground", "scribe"]).toContain(a.seatType);
    }
    expect(needs).toBeGreaterThan(900);
  });

  it("emits one seat.assigned per assignment through the outbox", async () => {
    expect(await count("select count(*) from outbox where routing_key = 'seat.assigned.v1'")).toBe(first.assigned);
    await waitFor("outbox drained", async () => ((await count("select count(*) from outbox where published_at is null")) === 0 ? true : undefined), 300_000, 1000);
  });

  it("an identical rerun gives the same hash and writes nothing", async () => {
    const rows = await count("select count(*) from assignments");
    const outbox = await count("select count(*) from outbox where routing_key = 'seat.assigned.v1'");
    const started = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: SEED });
    const again = await waitRun(started.body.runId);
    expect(again.status).toBe("completed");
    expect(again.inputHash).toBe(first.inputHash);
    expect(again.resultHash).toBe(first.resultHash);
    expect(again.written).toBe(0);
    expect(again.superseded).toBe(0);
    expect(await count("select count(*) from assignments")).toBe(rows);
    expect(await count("select count(*) from outbox where routing_key = 'seat.assigned.v1'")).toBe(outbox);
    expect(hashOf((await exportAll<ExportItem>("/admin/allocation/assignments")).items)).toBe(first.resultHash);
  });

  it("verify recomputes and matches", async () => {
    const r = await call<{ match: boolean; storedHash: string; recomputedHash: string; activeHash: string }>("POST", "/admin/allocation/verify");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ match: true, storedHash: first.resultHash, recomputedHash: first.resultHash, activeHash: first.resultHash });
  });

  it("verify is not a match when the input changed or the unplaced table was edited by hand", async () => {
    type V = { match: boolean; inputUnchanged: boolean; unplacedMatch: boolean };
    // A late applicant whom the run would leave out: assignments stay identical, the input does not.
    await pool.query(
      "insert into applicants (candidate_id, district_prefs, need_ground, need_scribe, applied_at) values ('C9999999', array['D1','D1','D1'], false, false, now())",
    );
    const changed = await call<V>("POST", "/admin/allocation/verify");
    expect(changed.body).toMatchObject({ match: false, inputUnchanged: false });
    await pool.query("delete from applicants where candidate_id = 'C9999999'");
    const dropped = (await pool.query("delete from unplaced where candidate_id = (select min(candidate_id) from unplaced) returning candidate_id, run_id, reason")).rows[0];
    const edited = await call<V>("POST", "/admin/allocation/verify");
    expect(edited.body).toMatchObject({ match: false, unplacedMatch: false, inputUnchanged: true });
    await pool.query("insert into unplaced (candidate_id, run_id, reason) values ($1, $2, $3)", [dropped.candidate_id, dropped.run_id, dropped.reason]);
    expect((await call<V>("POST", "/admin/allocation/verify")).body).toMatchObject({ match: true, inputUnchanged: true, unplacedMatch: true });
  });

  it("self-checks for INV2 and INV3 pass with checked > 0", async () => {
    const r = await call<{ id: string; name: string; ok: boolean; checked: number }[]>("GET", "/ops/invariants");
    expect(r.status).toBe(200);
    for (const id of ["INV2", "INV3"]) {
      const checks = r.body.filter((c) => c.id === id);
      expect(checks.length).toBeGreaterThan(0);
      for (const c of checks) expect(c, c.name).toMatchObject({ ok: true });
      expect(Math.max(...checks.map((c) => c.checked))).toBeGreaterThan(0);
    }
  });

  it("the candidate sees only their own seat", async () => {
    const mine = firstExport[0] as ExportItem;
    const r = await call<{ candidateId: string; seatNo: number }>("GET", "/me/seat", undefined, { token: candidateToken(mine.candidateId) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ candidateId: mine.candidateId, seatNo: mine.seatNo });
    expect((await call("GET", "/me/seat", undefined, { token: candidateToken("C9999999") })).status).toBe(404);
    expect((await call("GET", "/me/seat", undefined, { token: CONTROLLER })).status).toBe(403);
    expect((await call("GET", "/admin/centres", undefined, { token: candidateToken(mine.candidateId) })).status).toBe(403);
  });
});

describe("database refuses what the invariants forbid", () => {
  async function constraintOfInsert(sqlText: string, params: unknown[]): Promise<string | undefined> {
    try {
      await pool.query(sqlText, params);
      return undefined;
    } catch (err) {
      return (err as { constraint?: string }).constraint;
    }
  }

  const insert = `insert into assignments (candidate_id, version, centre_id, shift_id, seat_no, seat_type, pref_rank, run_id, status, reason, created_at)
                  values ($1, $2, $3, $4, $5, $6, 1, $7, 'active', 'initial', now())`;

  it("a second active assignment on an occupied seat fails with uq_assignments_active_seat", async () => {
    const taken = firstExport[0] as ExportItem;
    // An unplaced candidate if there is one, otherwise the last placed one (the next tests use the first ones).
    const other = (await pool.query<{ candidate_id: string }>("select candidate_id from unplaced limit 1")).rows[0]?.candidate_id
      ?? (firstExport[firstExport.length - 1] as ExportItem).candidateId;
    // Free the other candidate's own seat first so only the seat rule can refuse the row.
    await pool.query("update assignments set status = 'superseded' where candidate_id = $1 and status = 'active'", [other]);
    const name = await constraintOfInsert(insert, [other, 99, taken.centreId, taken.shiftId, taken.seatNo, taken.seatType, taken.runId]);
    expect(name).toBe("uq_assignments_active_seat");
  });

  it("a second active seat for one candidate fails with uq_assignments_active_candidate", async () => {
    const holder = firstExport[1] as ExportItem;
    // Every seat is taken (D-30), so free one by ending another candidate's seat first.
    const freed = firstExport[5] as ExportItem;
    await pool.query("update assignments set status = 'superseded' where candidate_id = $1 and status = 'active'", [freed.candidateId]);
    const free = { centre_id: freed.centreId, shift_id: freed.shiftId, seat_no: freed.seatNo, seat_type: freed.seatType };
    expect(free).toBeDefined();
    const name = await constraintOfInsert(insert, [holder.candidateId, 99, free?.centre_id, free?.shift_id, free?.seat_no, free?.seat_type, holder.runId]);
    expect(name).toBe("uq_assignments_active_candidate");
  });

  it("a seat that does not exist, or claimed with the wrong type, fails with fk_assignments_seat", async () => {
    const someone = firstExport[2] as ExportItem;
    await pool.query("update assignments set status = 'superseded' where candidate_id = $1 and status = 'active'", [someone.candidateId]);
    expect(await constraintOfInsert(insert, [someone.candidateId, 99, someone.centreId, someone.shiftId, 99_999, "general", someone.runId])).toBe("fk_assignments_seat");
    const wrongType = someone.seatType === "general" ? "scribe" : "general";
    expect(await constraintOfInsert(insert, [someone.candidateId, 99, someone.centreId, someone.shiftId, someone.seatNo, wrongType, someone.runId])).toBe("fk_assignments_seat");
  });

  it("two queued runs fail with uq_runs_one_active", async () => {
    const q = "insert into runs (run_id, kind, seed, status, trace_id, created_at) values (gen_random_uuid(), 'full', 0, 'queued', 't', now())";
    await pool.query(q);
    expect(await constraintOfInsert(q, [])).toBe("uq_runs_one_active");
    await pool.query("delete from runs where status = 'queued'");
  });

  it("the INV2 and INV3 self-checks fail on broken data", async () => {
    // The tests above superseded seats by hand: the stored hash no longer matches the active rows.
    const r = await call<{ id: string; name: string; ok: boolean }[]>("GET", "/ops/invariants");
    expect(r.body.find((c) => c.name === "stored result hash equals the active assignments")?.ok).toBe(false);
    expect(r.body.find((c) => c.name === "one active seat or one unplaced row per applicant")?.ok).toBe(false);
  });
});

describe("one run at a time, idempotent start, add-only centres", () => {
  it("a second POST while a run is queued or running gives 409 RUN_IN_PROGRESS with the active run", async () => {
    const a = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: SEED });
    const b = await call<{ error: { code: string; blockers: { runId: string }[] } }>("POST", "/admin/allocation/runs", { seed: SEED });
    expect(a.status).toBe(202);
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe("RUN_IN_PROGRESS");
    expect(b.body.error.blockers[0]?.runId).toBe(a.body.runId);
    const done = await waitRun(a.body.runId);
    expect(done.status).toBe("completed");
    // The run repaired the rows broken by hand above: back to the original result.
    expect(done.resultHash).toBe(first.resultHash);
    expect(done.written).toBeGreaterThan(0);
  });

  it("the same Idempotency-Key returns the same run, a different body with it gives 409", async () => {
    const headers = { "idempotency-key": "it-run-key-1" };
    const a = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: SEED }, { headers });
    const b = await call<{ runId: string }>("POST", "/admin/allocation/runs", { seed: SEED }, { headers });
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(b.body.runId).toBe(a.body.runId);
    expect((await call("POST", "/admin/allocation/runs", { seed: 7 }, { headers })).status).toBe(409);
    await waitRun(a.body.runId);
  });

  it("after a completed run, fewer seats give 409 and more seats are accepted", async () => {
    const fewer = centres.map((c, i) => (i === 0 ? { ...c, shifts: { ...c.shifts, S2: { ...CAP, general: CAP.general - 1 } } } : c));
    const r1 = await call<{ error: { code: string; blockers: unknown[] } }>("PUT", "/admin/centres", { centres: fewer });
    expect(r1.status).toBe(409);
    expect(r1.body.error.code).toBe("CAPACITY_REDUCTION_NOT_ALLOWED");
    const more = centres.map((c, i) => (i === 0 ? { ...c, shifts: { ...c.shifts, S2: { ...CAP, general: CAP.general + 5 } } } : c));
    const r2 = await call<{ saved: { seatsAdded: number } }>("PUT", "/admin/centres", { centres: more });
    expect(r2.status).toBe(200);
    expect(r2.body.saved.seatsAdded).toBe(5);
  });
});

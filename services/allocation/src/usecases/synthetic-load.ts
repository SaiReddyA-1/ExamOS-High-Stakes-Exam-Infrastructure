// POST /control/synthetic-load (test only, CONTROL_API=on): replaces the allocation data with a
// seeded synthetic population, generated inside PostgreSQL with generate_series (no row loop),
// for the 900,000 timing. Same seed and sizes give the same rows (md5 of seed and row number).
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { clock, conflict, logger, type Tx } from "@ph/platform";
import { syntheticCapacity, SYNTHETIC_DISTRICTS } from "../domain/synthetic.js";
import { activeRunId, ALLOCATION_LOCK_KEY, rows, setSetting } from "../db/queries.js";
import { DRY_RUN_SETTING } from "./start-run.js";

export interface SyntheticLoad {
  applicants: number;
  centres: number;
  seed: number;
  dryRun?: boolean | undefined;
}

const district = (expr: ReturnType<typeof sql>) => sql`'District ' || lpad(((${expr}) + 1)::text, 2, '0')`;

async function insertApplicants(tx: Tx, n: number, seed: number): Promise<void> {
  const d = SYNTHETIC_DISTRICTS;
  await tx.execute(sql`
    insert into applicants (candidate_id, district_prefs, need_ground, need_scribe, applied_at)
    select 'C' || lpad(g.n::text, 7, '0'),
           array[${district(sql`x.p1`)}, ${district(sql`(x.p1 + x.o2) % ${d}`)}, ${district(sql`(x.p1 + y.o3) % ${d}`)}],
           (h.h4 % 1000) < 50,
           (h.h5 % 1000) < 10,
           timestamptz '2026-10-01 00:00:00+00' + make_interval(secs => (h.h6 % 2592000)::int)
    from generate_series(1, ${n}::int) as g(n)
    cross join lateral (
      select ('x' || substr(m.a, 1, 8))::bit(32)::bigint as h1, ('x' || substr(m.a, 9, 8))::bit(32)::bigint as h2,
             ('x' || substr(m.a, 17, 8))::bit(32)::bigint as h3, ('x' || substr(m.a, 25, 8))::bit(32)::bigint as h4,
             ('x' || substr(m.b, 1, 8))::bit(32)::bigint as h5, ('x' || substr(m.b, 9, 8))::bit(32)::bigint as h6
      from (select md5(${seed}::text || ':' || g.n || ':a') as a, md5(${seed}::text || ':' || g.n || ':b') as b) m
    ) h
    cross join lateral (select (h.h1 % ${d})::int as p1, (1 + h.h2 % ${d - 1})::int as o2) x
    cross join lateral (select (1 + ((x.o2 - 1) + 1 + h.h3 % ${d - 2}) % ${d - 1})::int as o3) y`);
}

async function insertCentresAndSeats(tx: Tx, centres: number, applicants: number): Promise<number> {
  const cap = syntheticCapacity(applicants, centres);
  await tx.execute(sql`
    insert into centres (centre_id, name, address, district)
    select 'CEN' || lpad(i::text, 5, '0'), 'Centre ' || i, i || ' College Road', ${district(sql`(i - 1) % ${SYNTHETIC_DISTRICTS}`)}
    from generate_series(1, ${centres}::int) as i`);
  const seats = await rows<{ n: number }>(tx, sql`
    with ins as (
      insert into seats (centre_id, shift_id, seat_no, seat_type)
      select c.centre_id, s.shift_id, k,
             case when k <= ${cap.scribe} then 'scribe' when k <= ${cap.scribe + cap.ground} then 'ground' else 'general' end
      from centres c cross join (values ('S1'), ('S2'), ('S3')) as s(shift_id) cross join generate_series(1, ${cap.perShift}::int) as k
      returning 1
    ) select count(*)::int as n from ins`);
  return seats[0]?.n ?? 0;
}

export async function syntheticLoad(db: NodePgDatabase, body: SyntheticLoad) {
  const t0 = clock.realNow();
  const seats = await db.transaction(async (tx) => {
    await tx.execute(sql`set local statement_timeout = '900s'`);
    const locked = await rows<{ ok: boolean }>(tx, sql`select pg_try_advisory_xact_lock(${ALLOCATION_LOCK_KEY}) as ok`);
    const active = await activeRunId(tx);
    if (!locked[0]?.ok || active !== undefined) throw conflict("RUN_IN_PROGRESS", "an allocation run is queued or running", [{ runId: active ?? null }]);
    await tx.execute(sql`truncate assignments, unplaced, runs, seats, centres, applicants`);
    await insertApplicants(tx, body.applicants, body.seed);
    const n = await insertCentresAndSeats(tx, body.centres, body.applicants);
    await setSetting(tx, DRY_RUN_SETTING, body.dryRun === true);
    return n;
  });
  const durationMs = clock.realNow() - t0;
  logger.info({ applicants: body.applicants, centres: body.centres, seats, dryRun: body.dryRun === true, durationMs }, "synthetic allocation data loaded");
  return { applicants: body.applicants, centres: body.centres, seats, dryRun: body.dryRun === true, durationMs };
}

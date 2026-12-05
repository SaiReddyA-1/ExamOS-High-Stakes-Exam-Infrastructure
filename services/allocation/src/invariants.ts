// Self-checks on the allocation database (GET /ops/invariants). The weakest evidence: the runner
// checks the same invariants from the export against what it seeded itself.
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SelfCheck } from "@ph/platform";
import { activeHash, latestCompletedRun, rows, type Exec } from "./db/queries.js";

const SAMPLE = 10;

async function count(ex: Exec, q: ReturnType<typeof sql>): Promise<number> {
  return (await rows<{ n: number }>(ex, q))[0]?.n ?? 0;
}

function check(id: SelfCheck["id"], name: string, checked: number, bad: unknown[]): SelfCheck {
  return { id, name, ok: bad.length === 0, checked, violations: bad.length, sample: bad.slice(0, SAMPLE) };
}

/** INV2: every active seat is a real open seat of its type, used once, and no centre, shift and type has more active rows than seats. */
async function capacityCheck(db: NodePgDatabase): Promise<SelfCheck> {
  const checked = await count(db, sql`select count(*)::int as n from assignments where status = 'active'`);
  const bad = await rows<Record<string, unknown>>(db, sql`
    select 'over capacity' as problem, s.centre_id, s.shift_id, s.seat_type, s.seats, coalesce(a.used, 0) as used
    from (select centre_id, shift_id, seat_type, count(*)::int as seats from seats where status = 'open' group by 1, 2, 3) s
    left join (select centre_id, shift_id, seat_type, count(*)::int as used from assignments where status = 'active' group by 1, 2, 3) a
      using (centre_id, shift_id, seat_type)
    where coalesce(a.used, 0) > s.seats
    union all
    select 'seat used twice', centre_id, shift_id, null, count(*)::int, null from assignments where status = 'active'
    group by centre_id, shift_id, seat_no having count(*) > 1
    union all
    select 'seat missing, withdrawn or of another type', a.centre_id, a.shift_id, a.seat_type, a.seat_no, null
    from assignments a left join seats s on s.centre_id = a.centre_id and s.shift_id = a.shift_id and s.seat_no = a.seat_no
    where a.status = 'active' and (s.seat_no is null or s.status <> 'open' or s.seat_type <> a.seat_type)
    limit 100`);
  return check("INV2", "active seats within capacity, one candidate per seat", checked, bad);
}

/** INV2 (scenario 2): a scribe need holds a scribe seat; a ground-floor need a ground or scribe seat. */
async function accessibilityCheck(db: NodePgDatabase): Promise<SelfCheck> {
  const checked = await count(db, sql`
    select count(*)::int as n from assignments a join applicants p using (candidate_id)
    where a.status = 'active' and (p.need_scribe or p.need_ground)`);
  const bad = await rows<Record<string, unknown>>(db, sql`
    select a.candidate_id, a.seat_type, p.need_ground, p.need_scribe
    from assignments a join applicants p using (candidate_id)
    where a.status = 'active'
      and ((p.need_scribe and a.seat_type <> 'scribe') or (p.need_ground and a.seat_type not in ('ground', 'scribe')))
    limit 100`);
  return check("INV2", "accessibility needs met by seat type", checked, bad);
}

/**
 * INV3: every applicant known before the last completed run has exactly one active seat or one
 * unplaced row (never both, never neither). Applicants that arrived after it wait for the next run.
 */
async function coverageCheck(db: NodePgDatabase): Promise<SelfCheck> {
  const bad = await rows<Record<string, unknown>>(db, sql`
    with cutoff as (select input_cutoff_at from runs where status = 'completed' order by seq desc limit 1),
    known as (select candidate_id from applicants where projected_at <= (select input_cutoff_at from cutoff)),
    seats as (select candidate_id, count(*)::int as n from assignments where status = 'active' group by 1)
    select k.candidate_id, coalesce(s.n, 0) as active_seats, (u.candidate_id is not null) as unplaced
    from known k left join seats s using (candidate_id) left join unplaced u using (candidate_id)
    where coalesce(s.n, 0) + (case when u.candidate_id is null then 0 else 1 end) <> 1
    limit 100`);
  const checked = await count(db, sql`
    select count(*)::int as n from applicants
    where projected_at <= (select input_cutoff_at from runs where status = 'completed' order by seq desc limit 1)`);
  return check("INV3", "one active seat or one unplaced row per applicant", checked, bad);
}

/** INV3: the hash stored by the last completed run equals the hash of the active assignments now. */
async function hashCheck(db: NodePgDatabase): Promise<SelfCheck> {
  const run = await latestCompletedRun(db);
  if (!run) return check("INV3", "stored result hash equals the active assignments", 0, []);
  const active = await activeHash(db);
  const bad = active.hash === run.result_hash ? [] : [{ runId: run.run_id, storedHash: run.result_hash, activeHash: active.hash }];
  return check("INV3", "stored result hash equals the active assignments", active.count, bad);
}

export function allocationSelfChecks(db: NodePgDatabase): () => Promise<SelfCheck[]> {
  return async () => [await capacityCheck(db), await accessibilityCheck(db), await coverageCheck(db), await hashCheck(db)];
}

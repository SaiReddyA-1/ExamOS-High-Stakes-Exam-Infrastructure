// The full allocation run (worker job). One transaction: load, compute with the pure function,
// write only the difference set-based in batches, outbox rows, run row, allocation.completed.
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { EVENTS_EXCHANGE, routingKeyFor, SeatAssignedSchema } from "@ph/contracts";
import { clock, crashPoint, currentTraceId, emit, isInfrastructureError, logger, PermanentError, type Tx } from "@ph/platform";
import { allocateCompact, assignmentAt, unplacedById, type CompactResult } from "../domain/allocate.js";
import { compareText } from "../domain/allocate.js";
import { inputHashCompact, resultHashCompact } from "../domain/hash.js";
import { EXAM_SCHEDULE } from "../domain/schedule.js";
import type { AssignmentOut, UnplacedOut } from "../domain/types.js";
import { trackHeapPeak } from "../heap.js";
import { ALLOCATION_LOCK_KEY, BATCH_ROWS, chunks, loadActiveSeatsAfter, loadCompactInput, loadUnplaced, rows } from "../db/queries.js";

/** PLAN E.2: allocation.jobs gets 3 attempts, then the dead-letter queue and a failed run. */
export const MAX_RUN_ATTEMPTS = 3;

interface ClaimedRun {
  runId: string;
  seed: number;
  dryRun: boolean;
}

interface WriteCounts {
  written: number;
  superseded: number;
  unplacedChanged: number;
}

/**
 * Compare-and-set queued (or abandoned running) to running. SKIP LOCKED: if another worker holds
 * the row inside its run transaction, this delivery is a duplicate and does nothing.
 */
export async function claimRun(db: NodePgDatabase, runId: string): Promise<{ attempts: number } | null> {
  const r = await rows<{ attempts: number }>(
    db,
    sql`update runs set status = 'running', attempts = attempts + 1, claimed_at = now()
        where run_id = ${runId} and status in ('queued', 'running')
          and run_id in (select run_id from runs where run_id = ${runId} for update skip locked)
        returning attempts`,
  );
  return r[0] ?? null;
}

export async function failRun(db: NodePgDatabase | Tx, runId: string, error: string): Promise<void> {
  const failed = await rows<{ run_id: string }>(
    db,
    sql`update runs set status = 'failed', error = ${error}, completed_at = ${clock.iso()}
        where run_id = ${runId} and status in ('queued', 'running') returning run_id`,
  );
  if (failed.length === 0) return;
  await emit(db, "ops.alert", 1, runId, {
    code: "ALLOCATION_RUN_FAILED",
    severity: "critical",
    message: "allocation run failed",
    context: { runId, error },
  });
  logger.error({ runId, error }, "allocation run failed");
}

async function lockRun(tx: Tx, runId: string): Promise<ClaimedRun | null> {
  const r = await rows<{ seed: number; dry_run: boolean }>(
    tx,
    sql`select seed, dry_run from runs where run_id = ${runId} and status = 'running' for update skip locked`,
  );
  return r[0] ? { runId, seed: r[0].seed, dryRun: r[0].dry_run } : null;
}

async function insertAssignments(tx: Tx, runId: string, batch: readonly AssignmentOut[], now: string): Promise<void> {
  await tx.execute(sql`
    insert into assignments (candidate_id, version, centre_id, shift_id, seat_no, seat_type, pref_rank, run_id, status, reason, created_at)
    select u.candidate_id, coalesce(m.v, 0) + 1, u.centre_id, u.shift_id, u.seat_no, u.seat_type, u.pref_rank,
           ${runId}::uuid, 'active', 'initial', ${now}::timestamptz
    from unnest(${sql.param(batch.map((a) => a.candidateId))}::text[], ${sql.param(batch.map((a) => a.centreId))}::text[],
                ${sql.param(batch.map((a) => a.shiftId))}::text[], ${sql.param(batch.map((a) => a.seatNo))}::int[],
                ${sql.param(batch.map((a) => a.seatType))}::text[], ${sql.param(batch.map((a) => a.prefRank))}::smallint[])
         as u(candidate_id, centre_id, shift_id, seat_no, seat_type, pref_rank)
    left join lateral (select max(version) as v from assignments x where x.candidate_id = u.candidate_id) m on true`);
}

/** Unplaced rows mirror the result: delete what no longer holds, insert what is new. */
async function applyUnplaced(tx: Tx, runId: string, next: readonly UnplacedOut[]): Promise<number> {
  const current = await loadUnplaced(tx);
  const nextById = new Map(next.map((u) => [u.candidateId, u.reason]));
  const stale = [...current].filter(([id, reason]) => nextById.get(id) !== reason).map(([id]) => id);
  const fresh = next.filter((u) => current.get(u.candidateId) !== u.reason);
  for (const ids of chunks(stale)) await tx.execute(sql`delete from unplaced where candidate_id = any(${sql.param(ids)}::text[])`);
  for (const batch of chunks(fresh)) {
    await tx.execute(sql`
      insert into unplaced (candidate_id, run_id, reason)
      select u.candidate_id, ${runId}::uuid, u.reason
      from unnest(${sql.param(batch.map((u) => u.candidateId))}::text[], ${sql.param(batch.map((u) => u.reason))}::text[]) as u(candidate_id, reason)`);
  }
  return stale.length + fresh.length;
}

/** Index of the applicant with this id (binary search over the id order), or -1. */
function indexOfId(r: CompactResult, id: string): number {
  let lo = 0;
  let hi = r.idOrder.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const i = r.idOrder[mid] as number;
    const c = compareText(r.input.ids[i] as string, id);
    if (c === 0) return i;
    if (c < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * Writes the difference only, so a rerun on identical input writes nothing. Supersede first (the
 * current active seats are read in key order batches and compared one by one), then insert.
 * Peak memory stays at the compact result plus one batch.
 */
async function applyResult(tx: Tx, runId: string, result: CompactResult, now: string): Promise<WriteCounts> {
  const kept = new Uint8Array(result.input.n);
  let superseded = 0;
  for (let after = ""; ; ) {
    const batch = await loadActiveSeatsAfter(tx, after, BATCH_ROWS);
    const drop: string[] = [];
    for (const cur of batch) {
      const i = indexOfId(result, cur.candidateId);
      const pool = i >= 0 && (result.poolOf[i] as number) >= 0 ? result.input.pools[result.poolOf[i] as number] : undefined;
      if (i >= 0 && pool && pool.centreId === cur.centreId && pool.shiftId === cur.shiftId && result.seatNo[i] === cur.seatNo) kept[i] = 1;
      else drop.push(cur.candidateId);
    }
    for (const ids of chunks(drop)) {
      await tx.execute(sql`update assignments set status = 'superseded', superseded_at = ${now}
                           where status = 'active' and candidate_id = any(${sql.param(ids)}::text[])`);
    }
    superseded += drop.length;
    if (batch.length < BATCH_ROWS) break;
    after = (batch[batch.length - 1] as { candidateId: string }).candidateId;
  }
  let written = 0;
  let pending: AssignmentOut[] = [];
  for (const i of result.idOrder) {
    if ((result.poolOf[i] as number) < 0 || kept[i] === 1) continue;
    pending.push(assignmentAt(result, i));
    if (pending.length >= BATCH_ROWS) {
      await insertAssignments(tx, runId, pending, now);
      written += pending.length;
      pending = [];
    }
  }
  if (pending.length > 0) {
    await insertAssignments(tx, runId, pending, now);
    written += pending.length;
  }
  const unplacedChanged = await applyUnplaced(tx, runId, unplacedById(result));
  return { written, superseded, unplacedChanged };
}

const SCHEDULE_VALUES = sql.join(
  Object.entries(EXAM_SCHEDULE).map(([id, s]) => sql`(${id}::text, ${s.date}::text, ${s.reportingTime}::text)`),
  sql`, `,
);

/**
 * One seat.assigned outbox row per assignment this run wrote, in one INSERT ... SELECT (no loop
 * over rows). The envelope is built the way emit builds it; one row is read back and checked
 * against the contract schema, so a mistake here fails the run instead of reaching consumers.
 */
async function writeSeatAssigned(tx: Tx, runId: string, producer: string, now: string): Promise<number> {
  const traceId = currentTraceId();
  const inserted = await rows<{ n: number }>(tx, sql`
    with e as (
      select gen_random_uuid() as event_id, a.candidate_id,
             jsonb_build_object(
               'candidateId', a.candidate_id, 'assignmentVersion', a.version,
               'centre', jsonb_build_object('id', c.centre_id, 'name', c.name, 'address', c.address, 'district', c.district),
               'shift', jsonb_build_object('id', a.shift_id, 'date', sch.date, 'reportingTime', sch.reporting_time),
               'seatNo', a.seat_no, 'seatType', a.seat_type, 'reason', a.reason, 'runId', a.run_id,
               'previous', case when p.candidate_id is null then null
                                else jsonb_build_object('centreId', p.centre_id, 'shiftId', p.shift_id, 'seatNo', p.seat_no) end
             ) as payload
      from assignments a
      join centres c on c.centre_id = a.centre_id
      join (values ${SCHEDULE_VALUES}) as sch(shift_id, date, reporting_time) on sch.shift_id = a.shift_id
      left join assignments p on p.candidate_id = a.candidate_id and p.version = a.version - 1
      where a.run_id = ${runId}::uuid and a.status = 'active'
    ), ins as (
      insert into outbox (outbox_id, event_id, kind, exchange, routing_key, priority, envelope, trace_id)
      select gen_random_uuid(), e.event_id, 'event', ${EVENTS_EXCHANGE}, ${routingKeyFor("seat.assigned", 1)}, null,
             jsonb_build_object('id', e.event_id, 'type', 'seat.assigned', 'version', 1, 'occurredAt', ${now}::text,
                                'producer', ${producer}::text, 'traceId', ${traceId}::text, 'subject', e.candidate_id, 'payload', e.payload),
             ${traceId}
      from e order by e.candidate_id
      returning 1
    )
    select count(*)::int as n from ins`);
  const n = inserted[0]?.n ?? 0;
  if (n > 0) await checkOneSeatAssigned(tx);
  return n;
}

async function checkOneSeatAssigned(tx: Tx): Promise<void> {
  const sample = await rows<{ payload: unknown }>(
    tx,
    sql`select envelope -> 'payload' as payload from outbox
        where published_at is null and routing_key = ${routingKeyFor("seat.assigned", 1)} order by seq desc limit 1`,
  );
  const parsed = SeatAssignedSchema.safeParse(sample[0]?.payload);
  if (!parsed.success) throw new PermanentError(`seat.assigned built in SQL does not match the contract: ${parsed.error.message}`);
}

async function priorResultHash(tx: Tx, runId: string, ih: string): Promise<string | undefined> {
  const r = await rows<{ result_hash: string }>(
    tx,
    sql`select result_hash from runs where kind = 'full' and status = 'completed' and input_hash = ${ih} and run_id <> ${runId}
        order by seq desc limit 1`,
  );
  return r[0]?.result_hash;
}

interface Finished {
  ih: string;
  rh: string;
  assigned: number;
  unplaced: number;
  counts: WriteCounts;
  events: number;
  durationMs: number;
}

async function completeRun(tx: Tx, run: ClaimedRun, f: Finished): Promise<void> {
  const { assigned, unplaced } = f;
  await tx.execute(sql`
    update runs set status = 'completed', input_hash = ${f.ih}, result_hash = ${f.rh}, assigned = ${assigned}, unplaced = ${unplaced},
           written = ${f.counts.written}, superseded = ${f.counts.superseded}, duration_ms = ${f.durationMs}, completed_at = ${clock.iso()}, error = null
    where run_id = ${run.runId}`);
  await emit(tx, "allocation.completed", 1, run.runId, { runId: run.runId, kind: "full", inputHash: f.ih, resultHash: f.rh, assigned, unplaced });
  if (unplaced > 0) {
    // PLAN C13: capacity wins; the controller sees who could not be placed and adds a centre.
    await emit(tx, "ops.alert", 1, run.runId, {
      code: "ALLOCATION_UNPLACED",
      severity: "warning",
      message: "some candidates could not be placed",
      context: { runId: run.runId, unplaced },
    });
  }
}

type Outcome = "completed" | "noop" | "nondeterministic";

/** Everything inside one transaction under the allocation lock. */
async function computeAndWrite(db: NodePgDatabase, runId: string, producer: string): Promise<Outcome> {
  return db.transaction(async (tx) => {
    // A 900,000 run is one deliberate long transaction; the platform's short defaults are for requests.
    await tx.execute(sql`set local statement_timeout = '900s'`);
    await tx.execute(sql`set local idle_in_transaction_session_timeout = '900s'`);
    await tx.execute(sql`select pg_advisory_xact_lock(${ALLOCATION_LOCK_KEY})`);
    const run = await lockRun(tx, runId);
    if (!run) return "noop";
    const t0 = clock.realNow();
    const heap = trackHeapPeak();
    const input = await loadCompactInput(tx);
    const t1 = clock.realNow();
    const ih = inputHashCompact(input, run.seed);
    const result = allocateCompact(input, run.seed);
    const rh = resultHashCompact(result);
    const t2 = clock.realNow();
    const prior = await priorResultHash(tx, runId, ih);
    if (prior !== undefined && prior !== rh) {
      heap.stop();
      await failRun(tx, runId, `same input hash ${ih} gave result ${rh}, earlier run gave ${prior}`);
      return "nondeterministic";
    }
    const now = clock.iso();
    const counts = await applyResult(tx, runId, result, now);
    const t3 = clock.realNow();
    const events = run.dryRun ? 0 : await writeSeatAssigned(tx, runId, producer, now);
    const t4 = clock.realNow();
    await completeRun(tx, run, { ih, rh, assigned: result.assigned, unplaced: result.unplaced, counts, events, durationMs: t4 - t0 });
    await crashPoint("allocation.run.before_commit");
    logger.info(
      { runId, applicants: input.n, assigned: result.assigned, unplaced: result.unplaced, ...counts, events,
        dryRun: run.dryRun, loadMs: t1 - t0, computeMs: t2 - t1, writeMs: t3 - t2, eventsMs: t4 - t3, totalMs: t4 - t0, heapPeakMb: heap.stop() },
      "allocation run completed",
    );
    return "completed";
  });
}

/** The allocation.jobs handler body for kind "full". Safe to run twice: a finished or locked run is a no-op. */
export async function executeFullRun(db: NodePgDatabase, runId: string, producer: string): Promise<void> {
  const claim = await claimRun(db, runId);
  if (!claim) {
    logger.info({ runId }, "allocation run already finished or held by another worker, nothing to do");
    return;
  }
  if (claim.attempts > MAX_RUN_ATTEMPTS) {
    await failRun(db, runId, `gave up after ${MAX_RUN_ATTEMPTS} attempts`);
    return;
  }
  try {
    await computeAndWrite(db, runId, producer);
  } catch (err) {
    // A database or broker outage is not the run's fault: the wrapper retries it without using an
    // attempt, and the claim counter above still bounds a run that keeps dying.
    if (isInfrastructureError(err)) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    if (err instanceof PermanentError || claim.attempts >= MAX_RUN_ATTEMPTS) {
      await failRun(db, runId, reason.slice(0, 500));
      throw new PermanentError(reason);
    }
    throw err;
  }
}

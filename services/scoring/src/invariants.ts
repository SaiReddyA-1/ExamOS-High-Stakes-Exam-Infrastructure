import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SelfCheck } from "@ph/contracts";
import { rows } from "./db/client.js";

interface Counted extends Record<string, unknown> {
  checked: number;
  violations: number;
  sample: unknown[] | null;
}

const toCheck = (id: SelfCheck["id"], name: string, c: Counted | undefined): SelfCheck => ({
  id, name, ok: (c?.violations ?? 0) === 0, checked: c?.checked ?? 0, violations: c?.violations ?? 0, sample: c?.sample ?? [],
});

/** INV4: every active response of a shift whose latest rescore run completed has a current score at that key version. */
async function scoresAtLatestKey(db: NodePgDatabase): Promise<SelfCheck> {
  const [c] = await rows<Counted>(db, sql`
    with latest as (
      select distinct on (shift_id) shift_id, version from answer_keys order by shift_id, version desc
    ), checked as (
      select r.sheet_id, r.read_version, s.read_version as scored_read_version, s.sheet_id is null as missing
      from responses r
      join latest l on l.shift_id = r.shift_id
      join rescore_runs rr on rr.shift_id = l.shift_id and rr.key_version = l.version and rr.status = 'completed'
      left join scores s on s.sheet_id = r.sheet_id and s.key_version = l.version
      where r.status = 'active'
    )
    select count(*)::int as checked,
      count(*) filter (where missing or scored_read_version <> read_version)::int as violations,
      (array_agg(sheet_id) filter (where missing or scored_read_version <> read_version))[1:5] as sample
    from checked`);
  return toCheck("INV4", "every active response has a current score at its shift's latest key", c);
}

/** INV4: each run's counter equals its done chunks; a completed run has every chunk done. */
async function rescoreCounters(db: NodePgDatabase): Promise<SelfCheck> {
  const [c] = await rows<Counted>(db, sql`
    with runs as (
      select r.run_id, r.done_chunks, r.total_chunks, r.status,
        (select count(*) from rescore_chunks c where c.run_id = r.run_id and c.status = 'done')::int as done,
        (select count(*) from rescore_chunks c where c.run_id = r.run_id)::int as total
      from rescore_runs r
    )
    select count(*)::int as checked,
      count(*) filter (where done_chunks <> done or total_chunks <> total or (status = 'completed' and done <> total))::int as violations,
      (array_agg(run_id::text) filter (where done_chunks <> done or total_chunks <> total or (status = 'completed' and done <> total)))[1:5] as sample
    from runs`);
  return toCheck("INV4", "rescore run counters match their chunks", c);
}

/** INV5: every revision entry equals the score (and normalised mark) it claims to come from, and the image hash it names. */
async function entriesTraceToSources(db: NodePgDatabase): Promise<SelfCheck> {
  const [c] = await rows<Counted>(db, sql`
    with checked as (
      select e.revision_no, e.candidate_id,
        (s.sheet_id is null or s.raw <> e.raw or r.image_sha256 <> e.image_sha256
         or (e.normalisation_version is not null and (n.sheet_id is null or n.normalised <> e.normalised))) as bad
      from result_entries e
      left join scores s on s.sheet_id = e.sheet_id and s.key_version = e.key_version
      left join responses r on r.sheet_id = e.sheet_id
      left join normalised_marks n on n.version = e.normalisation_version and n.sheet_id = e.sheet_id
    )
    select count(*)::int as checked, count(*) filter (where bad)::int as violations,
      (array_agg(revision_no || ':' || candidate_id) filter (where bad))[1:5] as sample
    from checked`);
  return toCheck("INV5", "revision entries trace to sheet, image hash, key version and normalisation version", c);
}

/** INV7: built revisions are numbered 1..n without gaps, and a changed entry with a previous entry has an explanation. */
async function revisionsExplained(db: NodePgDatabase): Promise<SelfCheck[]> {
  const [numbering] = await rows<Counted>(db, sql`
    with numbered as (select revision_no, row_number() over (order by revision_no)::int as expected from result_revisions)
    select count(*)::int as checked, count(*) filter (where revision_no <> expected)::int as violations,
      (array_agg(revision_no) filter (where revision_no <> expected))[1:5] as sample
    from numbered`);
  const [explained] = await rows<Counted>(db, sql`
    with checked as (
      select e.revision_no, e.candidate_id, (e.changed and e.explanation is null and p.candidate_id is not null) as bad
      from result_entries e
      left join result_entries p on p.revision_no = e.revision_no - 1 and p.candidate_id = e.candidate_id
    )
    select count(*)::int as checked, count(*) filter (where bad)::int as violations,
      (array_agg(revision_no || ':' || candidate_id) filter (where bad))[1:5] as sample
    from checked`);
  return [
    toCheck("INV7", "revision numbers are consecutive", numbering),
    toCheck("INV7", "every changed entry explains the change against the previous revision", explained),
  ];
}

export async function scoringSelfChecks(db: NodePgDatabase): Promise<SelfCheck[]> {
  return [await scoresAtLatestKey(db), await rescoreCounters(db), await entriesTraceToSources(db), ...(await revisionsExplained(db))];
}

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SelfCheck } from "@ph/platform";

async function count(db: NodePgDatabase, query: ReturnType<typeof sql>): Promise<number> {
  const found = await db.execute<{ n: number }>(query);
  return found.rows[0]?.n ?? 0;
}

/** INV4: nothing stored twice, nothing lost, one scoreable sheet per candidate. INV5: a released sheet traces to its image. */
export async function scanningChecks(db: NodePgDatabase): Promise<SelfCheck[]> {
  const sheets = await count(db, sql`select count(*)::int as n from sheets`);
  const entries = await count(db, sql`select count(*)::int as n from manifest_entries`);
  const twice = await db.execute<{ candidate_id: string }>(sql`
    select candidate_id from sheets where status in ('read', 'awaiting_attendance', 'released') group by candidate_id having count(*) > 1 limit 5`);
  const wrongSheet = await db.execute<{ sheet_ref: string }>(sql`
    select e.sheet_ref from manifest_entries e left join sheets s on s.sheet_id = e.sheet_id
    where e.status = 'stored' and (s.sheet_id is null or s.sha256 <> e.sha256) limit 5`);
  const lostBatch = await db.execute<{ batch_id: string }>(sql`
    select b.batch_id from batches b
    where b.status = 'complete' and (select count(*) from manifest_entries e where e.batch_id = b.batch_id and e.status = 'missing') > 0 limit 5`);
  const untraceable = await db.execute<{ sheet_id: string }>(sql`
    select s.sheet_id from sheets s left join readings r on r.sheet_id = s.sheet_id and r.read_version = s.read_version
    where s.status = 'released' and (r.sheet_id is null or s.object_key <> 'sheets/' || s.sha256) limit 5`);
  const released = await count(db, sql`select count(*)::int as n from sheets where status = 'released'`);
  const bad4 = twice.rows.length + wrongSheet.rows.length + lostBatch.rows.length;
  return [
    {
      id: "INV4", name: "No sheet lost or scored twice (scanning side)", ok: bad4 === 0, checked: sheets + entries, violations: bad4,
      sample: [...twice.rows, ...wrongSheet.rows, ...lostBatch.rows],
    },
    {
      id: "INV5", name: "Every released sheet has a reading and a content-addressed image key", ok: untraceable.rows.length === 0,
      checked: released, violations: untraceable.rows.length, sample: untraceable.rows,
    },
  ];
}

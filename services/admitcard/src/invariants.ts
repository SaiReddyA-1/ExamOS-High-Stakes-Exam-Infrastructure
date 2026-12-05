import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { SelfCheck } from "@ph/platform";

const SAMPLE = 5;

interface Counted {
  checked: number;
  violations: number;
  sample: unknown[];
}

async function oneValidCard(db: NodePgDatabase): Promise<Counted> {
  const total = await db.execute<{ n: number }>(sql`select count(*)::int as n from admit_cards where status = 'valid'`);
  const bad = await db.execute<{ candidate_id: string; n: number }>(sql`
    select candidate_id, count(*)::int as n from admit_cards where status = 'valid' group by candidate_id having count(*) > 1 limit ${SAMPLE}`);
  return { checked: total.rows[0]?.n ?? 0, violations: bad.rows.length, sample: bad.rows };
}

async function doneJobsHaveCards(db: NodePgDatabase): Promise<Counted> {
  const total = await db.execute<{ n: number }>(sql`select count(*)::int as n from card_jobs where status = 'done'`);
  const bad = await db.execute<{ candidate_id: string; card_version: number }>(sql`
    select j.candidate_id, j.card_version from card_jobs j
    where j.status = 'done'
      and not exists (select 1 from admit_cards a where a.candidate_id = j.candidate_id and a.version >= j.card_version)
    limit ${SAMPLE}`);
  return { checked: total.rows[0]?.n ?? 0, violations: bad.rows.length, sample: bad.rows };
}

/** What this service says about its own database. The runner checks the same facts from outside through the export and the verify route. */
export function admitcardChecks(db: NodePgDatabase): () => Promise<SelfCheck[]> {
  return async () => {
    const one = await oneValidCard(db);
    const done = await doneJobsHaveCards(db);
    return [
      { id: "INV8", name: "At most one valid admit card per candidate", ok: one.violations === 0, ...one },
      { id: "INV8", name: "Every finished card job has its card or a newer one", ok: done.violations === 0, ...done },
    ];
  };
}

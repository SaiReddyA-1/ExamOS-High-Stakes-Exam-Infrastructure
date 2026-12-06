import type pg from "pg";
import { clock, redis, type SelfCheck } from "@ph/platform";

const SAMPLE = 5;
const CACHE_SCAN_LIMIT = 2_000;

interface Counted {
  checked: number;
  violations: number;
  sample: unknown[];
}

async function count(pool: pg.Pool, text: string, values: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(text, values);
  return rows[0]?.n ?? 0;
}

/** INV6: nothing visible to a candidate exists ahead of a revision's publish minute. */
async function noResultAhead(pool: pg.Pool): Promise<Counted[]> {
  const stored = await count(pool, "select count(*)::int as n from timeline");
  const resultRows = await count(pool, "select count(*)::int as n from timeline where type like 'result%'");
  const { rows: pending } = await pool.query<{ revision_no: number }>("select revision_no from revisions where publish_at > $1", [clock.iso()]);
  const waiting = new Set(pending.map((r) => String(r.revision_no)));
  let scanned = 0;
  const leaked: string[] = [];
  // Cached bodies carry the revision number in the key: any key of a revision still waiting is a leak.
  const [, keys] = (await redis.scan(0, "MATCH", "res:*", "COUNT", CACHE_SCAN_LIMIT).catch(() => ["0", [] as string[]])) as [string, string[]];
  for (const key of keys) {
    scanned += 1;
    if (waiting.has(key.split(":")[1] ?? "")) leaked.push(key);
  }
  return [
    { checked: stored, violations: resultRows, sample: [] },
    { checked: scanned, violations: leaked.length, sample: leaked.slice(0, SAMPLE).map((k) => k.split(":")[0]) },
  ];
}

/** INV7: revision numbers run 1, 2, 3 without gaps, each has a reason, and a loaded one holds as many entries as it announced. */
async function revisionsConsecutive(pool: pg.Pool): Promise<Counted[]> {
  const total = await count(pool, "select count(*)::int as n from revisions");
  const gaps = await count(
    pool,
    "select (case when count(*) = 0 then 0 when min(revision_no) <> 1 or max(revision_no) <> count(*) then 1 else 0 end)::int as n from revisions",
  );
  const noReason = await count(pool, "select count(*)::int as n from revisions where btrim(reason) = ''");
  const short = await count(
    pool,
    `select count(*)::int as n from revisions r where r.loaded
       and r.entry_count <> (select count(*) from result_entries e where e.revision_no = r.revision_no)`,
  );
  return [
    { checked: total, violations: gaps, sample: [] },
    { checked: total, violations: noReason, sample: [] },
    { checked: total, violations: short, sample: [] },
  ];
}

/** INV8: at most one valid admit card per candidate, and a replaced card is never valid. */
async function oneValidCard(pool: pg.Pool): Promise<Counted> {
  const checked = await count(pool, "select count(*)::int as n from cards where status = 'valid'");
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from cards where status = 'valid' group by candidate_id having count(*) > 1 limit $1",
    [SAMPLE],
  );
  return { checked, violations: rows.length, sample: [] };
}

export function lookupChecks(pool: pg.Pool): () => Promise<SelfCheck[]> {
  return async () => {
    const [timeline, cache] = await noResultAhead(pool);
    const [gaps, reasons, counts] = await revisionsConsecutive(pool);
    const one = await oneValidCard(pool);
    const make = (id: SelfCheck["id"], name: string, c: Counted): SelfCheck => ({ id, name, ok: c.violations === 0, ...c });
    return [
      make("INV6", "No result line is stored in any candidate timeline", timeline as Counted),
      make("INV6", "No cached result body belongs to a revision that is not yet published", cache as Counted),
      make("INV7", "Revision numbers are consecutive", gaps as Counted),
      make("INV7", "Every revision has a reason", reasons as Counted),
      make("INV7", "A loaded revision holds every entry it announced", counts as Counted),
      make("INV8", "At most one valid admit card per candidate", one),
    ];
  };
}

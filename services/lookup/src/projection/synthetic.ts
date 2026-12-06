import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { LookupSettings } from "../config.js";
import { dobHash } from "../domain/dob.js";
import { candidateIdOf, syntheticBody, syntheticDob } from "../domain/synthetic.js";
import { SYNTHETIC_KEY } from "./rebuild.js";

const BATCH = 5000;

/**
 * Load test data: `count` candidates (candidate n has date of birth 1990-01-01 plus n mod 9000 days) and one loaded revision
 * with a result for each. No snapshot object and no event stand behind it. Returns the revision number.
 */
export async function createSyntheticRevision(
  db: NodePgDatabase,
  settings: LookupSettings,
  input: { count: number; seed: number; publishAt: string },
): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(727003)`);
    const next = await tx.execute<{ n: number }>(sql`select coalesce(max(revision_no), 0)::int + 1 as n from revisions`);
    const revisionNo = next.rows[0]?.n ?? 1;
    await tx.execute(sql`
      insert into revisions (revision_no, kind, reason, publish_at, key_versions, normalisation_version, supersedes, snapshot_key, snapshot_sha256, entry_count, loaded)
      values (${revisionNo}, 'provisional', 'synthetic load test data', ${input.publishAt}, '{}'::jsonb, 1, null, ${SYNTHETIC_KEY},
              ${"0".repeat(64)}, ${input.count}, false)`);
    for (let from = 1; from <= input.count; from += BATCH) {
      const to = Math.min(from + BATCH - 1, input.count);
      const people: { c: string; h: string }[] = [];
      const results: { c: string; b: unknown }[] = [];
      for (let n = from; n <= to; n += 1) {
        const c = candidateIdOf(n);
        people.push({ c, h: dobHash(settings.LOOKUP_PEPPER, c, syntheticDob(n)) });
        results.push({ c, b: syntheticBody(n, input.seed, input.count) });
      }
      await tx.execute(sql`
        insert into candidates (candidate_id, dob_hash, masked_name, masked_phone)
        select p->>'c', p->>'h', 'S*** T***', 'XXXXXX0000' from jsonb_array_elements(${JSON.stringify(people)}::jsonb) p
        on conflict do nothing`);
      await tx.execute(sql`
        insert into result_entries (revision_no, candidate_id, body)
        select ${revisionNo}, r->>'c', r->'b' from jsonb_array_elements(${JSON.stringify(results)}::jsonb) r`);
    }
    await tx.execute(sql`update revisions set loaded = true where revision_no = ${revisionNo}`);
    return revisionNo;
  });
}

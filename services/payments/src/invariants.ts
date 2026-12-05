import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registerInvariants, type SelfCheck } from "@ph/platform";

async function scalar(db: NodePgDatabase, query: ReturnType<typeof sql>): Promise<number> {
  const result = await db.execute(query);
  return Number((result.rows[0] as { n: number } | undefined)?.n ?? 0);
}

async function sample(db: NodePgDatabase, query: ReturnType<typeof sql>): Promise<unknown[]> {
  const result = await db.execute(query);
  return result.rows.slice(0, 5);
}

function check(name: string, checked: number, violations: number, sampleRows: unknown[]): SelfCheck {
  return { id: "INV1", name, ok: violations === 0, checked, violations, sample: sampleRows };
}

/** The payments service's own view of "fee charged once". The runner's outside check against the gateway ledger is what counts as proof. */
export function registerPaymentsInvariants(db: NodePgDatabase): void {
  registerInvariants(async () => {
    const orderCount = await scalar(db, sql`select count(*)::int as n from orders`);
    const paidCount = await scalar(db, sql`select count(*)::int as n from orders where status = 'paid'`);
    const overSettledSql = sql`select order_id from payment_attempts where status = 'succeeded' group by order_id having count(*) > 1`;
    const brokenPaidSql = sql`
      select o.order_id from orders o
      where o.status = 'paid' and (
        (select count(*) from payment_attempts a where a.order_id = o.order_id and a.status = 'succeeded') <> 1
        or (select count(*) from ledger l join payment_attempts a on a.attempt_id = l.attempt_id
            where a.order_id = o.order_id and a.status = 'succeeded' and l.kind = 'charge') <> 1)`;
    const feeEventsSql = sql`
      select envelope->'payload'->>'candidateId' as candidate_id from outbox
      where envelope->>'type' = 'fee.paid' group by 1 having count(*) > 1`;
    const feeEventCount = await scalar(db, sql`select count(*)::int as n from outbox where envelope->>'type' = 'fee.paid'`);
    const over = await scalar(db, sql`select count(*)::int as n from (${overSettledSql}) x`);
    const broken = await scalar(db, sql`select count(*)::int as n from (${brokenPaidSql}) x`);
    const dupEvents = await scalar(db, sql`select count(*)::int as n from (${feeEventsSql}) x`);
    return [
      check("at most one settled charge per order", orderCount, over, over > 0 ? await sample(db, overSettledSql) : []),
      check("every paid order has one succeeded attempt and one charge entry", paidCount, broken, broken > 0 ? await sample(db, brokenPaidSql) : []),
      check("fee.paid written at most once per candidate", feeEventCount, dupEvents, dupEvents > 0 ? await sample(db, feeEventsSql) : []),
    ];
  });
}

import { Router } from "express";
import { desc, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { paymentsApi } from "@ph/contracts";
import { requireRole } from "@ph/platform";
import { discrepancies } from "../db/schema.js";

type Summary = paymentsApi.PaymentsSummary;

async function countsBy(db: NodePgDatabase, table: "orders" | "payment_attempts"): Promise<Record<string, number>> {
  const result = await db.execute(sql`select status, count(*)::int as n from ${sql.identifier(table)} group by status`);
  const out: Record<string, number> = {};
  for (const row of result.rows as { status: string; n: number }[]) out[row.status] = row.n;
  return out;
}

async function ledgerTotals(db: NodePgDatabase, kind: "charge" | "refund"): Promise<{ count: number; amountPaise: number }> {
  const result = await db.execute(sql`select count(*)::int as n, coalesce(sum(amount_paise), 0)::int as total from ledger where kind = ${kind}`);
  const row = result.rows[0] as { n: number; total: number } | undefined;
  return { count: row?.n ?? 0, amountPaise: row?.total ?? 0 };
}

export function adminRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.use(requireRole("controller"));

  router.get("/discrepancies", async (_req, res) => {
    const rows = await db.select().from(discrepancies).orderBy(desc(discrepancies.at));
    res.json({
      items: rows.map((r) => ({
        id: r.id, orderId: r.orderId, attemptId: r.attemptId, seen: r.seen, claimedStatus: r.claimedStatus, at: r.at.toISOString(), resolved: r.resolved,
      })),
    });
  });

  router.get("/summary", async (_req, res) => {
    const orders = await countsBy(db, "orders");
    const attempts = await countsBy(db, "payment_attempts");
    // The outside check for scenario 1: candidates with more than one fee.paid event ever written.
    const dup = await db.execute(sql`
      select envelope->'payload'->>'candidateId' as candidate_id, count(*)::int as n
      from outbox where envelope->>'type' = 'fee.paid'
      group by 1 having count(*) > 1 order by 1 limit 100`);
    const body: Summary & { duplicateFeePaid: { candidateId: string; count: number }[] } = {
      orders: { created: orders["created"] ?? 0, pending: orders["pending"] ?? 0, paid: orders["paid"] ?? 0, waived: orders["waived"] ?? 0 },
      attempts: { pending: attempts["pending"] ?? 0, succeeded: attempts["succeeded"] ?? 0, failed: attempts["failed"] ?? 0, surplus: attempts["surplus"] ?? 0 },
      charges: await ledgerTotals(db, "charge"),
      refunds: await ledgerTotals(db, "refund"),
      duplicateFeePaid: (dup.rows as { candidate_id: string; n: number }[]).map((r) => ({ candidateId: r.candidate_id, count: r.n })),
    };
    res.json(body);
  });
  return router;
}

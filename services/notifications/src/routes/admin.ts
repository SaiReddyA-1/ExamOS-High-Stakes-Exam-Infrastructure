import { Router } from "express";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { notificationsApi } from "@ph/contracts";
import { badRequest, requireRole } from "@ph/platform";

const MAX_LIMIT = 5000;

interface CountRow extends Record<string, unknown> {
  status: string;
  n: number;
}

export function adminRouter(db: NodePgDatabase): Router {
  const router = Router();

  router.get("/admin/notifications/summary", requireRole("controller"), async (_req, res) => {
    const total = await db.execute<{ n: number }>(sql`select count(*)::int as n from notifications`);
    const byStatus = await db.execute<CountRow>(sql`select status, count(*)::int as n from deliveries group by status`);
    const deliveries = Object.fromEntries(notificationsApi.DeliveryStatusSchema.options.map((s) => [s, 0])) as Record<string, number>;
    for (const row of byStatus.rows) deliveries[row.status] = row.n;
    res.json({ notifications: total.rows[0]?.n ?? 0, deliveries });
  });

  // Candidates no channel has reached: nothing delivered, nothing still in flight (or no contact at all). For the helpdesk to call.
  router.get("/admin/unreached", requireRole("controller", "helpdesk"), async (req, res) => {
    const raw = req.query["limit"];
    const limit = raw === undefined ? 1000 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw badRequest("BAD_LIMIT", `limit must be 1 to ${MAX_LIMIT}`);
    const { rows } = await db.execute<{ candidate_id: string; kind: string }>(sql`
      select n.candidate_id, n.kind from notifications n
      where not exists (
              select 1 from deliveries d where d.notification_id = n.notification_id
                and d.status in ('delivered', 'queued', 'sending', 'accepted'))
        and (exists (select 1 from deliveries d where d.notification_id = n.notification_id)
             or not exists (select 1 from contacts c where c.candidate_id = n.candidate_id))
      order by n.seq limit ${limit}`);
    res.json({ items: rows.map((r) => ({ candidateId: r.candidate_id, kind: r.kind })) });
  });

  return router;
}

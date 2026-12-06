import { Router } from "express";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { requireRole } from "@ph/platform";

const LIMIT = 200;

interface NoteRow extends Record<string, unknown> {
  notification_id: string;
  kind: string;
}
interface DeliveryRow extends Record<string, unknown> {
  notification_id: string;
  channel: string;
  status: string;
}

/** The caller's own messages and whether each reached them. The candidate id comes from the token, never from the request. */
export function meRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.get("/me/notifications", requireRole("candidate"), async (req, res) => {
    const candidateId = req.auth?.sub ?? "";
    const notes = await db.execute<NoteRow>(sql`
      select notification_id, kind from notifications where candidate_id = ${candidateId} order by seq desc limit ${LIMIT}`);
    const ids = notes.rows.map((n) => n.notification_id);
    const deliveries =
      ids.length === 0
        ? { rows: [] as DeliveryRow[] }
        : await db.execute<DeliveryRow>(sql`
            select notification_id, channel, status from deliveries
            where notification_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) order by created_at, channel`);
    const items = notes.rows.map((n) => ({
      notificationId: n.notification_id,
      kind: n.kind,
      deliveries: deliveries.rows.filter((d) => d.notification_id === n.notification_id).map((d) => ({ channel: d.channel, status: d.status })),
    }));
    res.json({ items });
  });
  return router;
}

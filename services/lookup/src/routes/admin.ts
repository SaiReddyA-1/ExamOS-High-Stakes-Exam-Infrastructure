import { Router } from "express";
import type pg from "pg";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { lookupApi } from "@ph/contracts";
import { clock, parse, requireRole } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { createSyntheticRevision } from "../projection/synthetic.js";
import { rebuild } from "../projection/rebuild.js";

const OVERVIEW_TTL_MS = 3_000;
const ALERT_LIMIT = 200;

// event types counted in the overview, under the names the console shows
const EVENT_COUNTS: Record<string, string> = {
  "application.confirmed": "applicationsConfirmed",
  "fee.paid": "feesPaid",
  "seat.assigned": "seatsAssigned",
  "admitcard.issued": "cardsIssuedEvents",
  "sheet.received": "sheetsReceived",
  "sheet.read": "sheetsRead",
  "result.revision.approved": "revisionsApproved",
  "objection.resolved": "objectionsResolved",
  "refund.completed": "refundsCompleted",
  "notification.delivered": "notificationsDelivered",
};

function createOverview(pool: pg.Pool): () => Promise<Record<string, number>> {
  let value: Record<string, number> = {};
  let at = Number.NEGATIVE_INFINITY;
  return async () => {
    if (clock.realNow() - at < OVERVIEW_TTL_MS) return value;
    const [types, tables] = await Promise.all([
      pool.query<{ type: string; n: number }>("select type, count(*)::int as n from event_log group by type"),
      pool.query<Record<string, number>>(`select
        (select count(*) from candidates)::int as "candidates",
        (select count(*) from cards where status = 'valid')::int as "cardsValid",
        (select count(*) from cards where status <> 'valid')::int as "cardsInvalid",
        (select count(*) from revisions where loaded)::int as "revisionsLoaded",
        (select count(*) from alerts where not acknowledged)::int as "alertsOpen",
        (select count(*) from event_log)::int as "eventsLogged"`),
    ]);
    const next: Record<string, number> = { ...tables.rows[0] };
    for (const [type, key] of Object.entries(EVENT_COUNTS)) next[key] = types.rows.find((r) => r.type === type)?.n ?? 0;
    value = next;
    at = clock.realNow();
    return value;
  };
}

interface AlertRow {
  event_id: string;
  code: string;
  severity: "info" | "warning" | "critical";
  message: string;
  context: Record<string, unknown>;
  occurred_at: Date;
  acknowledged: boolean;
}

export function adminRouter(
  pool: pg.Pool,
  db: NodePgDatabase,
  settings: LookupSettings,
  afterChange: () => Promise<void>,
  controlApi: boolean,
): Router {
  const router = Router();
  const overview = createOverview(pool);

  router.get("/admin/overview", requireRole("controller"), async (_req, res) => {
    res.json({ counts: await overview() });
  });

  router.get("/admin/alerts", requireRole("controller"), async (_req, res) => {
    const { rows } = await pool.query<AlertRow>(
      "select event_id, code, severity, message, context, occurred_at, acknowledged from alerts order by occurred_at desc, event_id limit $1",
      [ALERT_LIMIT],
    );
    res.json({
      items: rows.map((r) => ({
        eventId: r.event_id, code: r.code, severity: r.severity, message: r.message, context: r.context,
        occurredAt: r.occurred_at.toISOString(), acknowledged: r.acknowledged,
      })),
    });
  });

  router.post("/admin/rebuild", requireRole("controller"), async (_req, res) => {
    const report = await rebuild(pool, db, settings);
    await afterChange();
    res.json(report);
  });

  if (controlApi) {
    router.post("/control/synthetic-revision", requireRole("controller"), async (req, res) => {
      const body = parse(lookupApi.SyntheticRevisionRequestSchema, req.body);
      const revisionNo = await createSyntheticRevision(db, settings, body);
      await afterChange();
      res.status(201).json({ revisionNo, count: body.count });
    });
  }

  return router;
}

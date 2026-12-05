import { Router } from "express";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { paymentsApi } from "@ph/contracts";
import { notFound, requireRole } from "@ph/platform";
import { orders, paymentAttempts } from "../db/schema.js";
import { payOrder, type PayDeps } from "../usecases/pay.js";

type OrderView = paymentsApi.OrderView;

async function viewsFor(db: NodePgDatabase, rows: (typeof orders.$inferSelect)[]): Promise<OrderView[]> {
  if (rows.length === 0) return [];
  const attempts = await db
    .select()
    .from(paymentAttempts)
    .where(inArray(paymentAttempts.orderId, rows.map((r) => r.orderId)))
    .orderBy(asc(paymentAttempts.attemptNo));
  return rows.map((o) => ({
    orderId: o.orderId,
    purpose: o.purpose as OrderView["purpose"],
    amountPaise: o.amountPaise,
    status: o.status as OrderView["status"],
    attempts: attempts
      .filter((a) => a.orderId === o.orderId)
      .map((a) => ({ attemptId: a.attemptId, status: a.status as OrderView["attempts"][number]["status"], createdAt: a.createdAt.toISOString() })),
  }));
}

export function meOrdersRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.get("/orders", requireRole("candidate"), async (req, res) => {
    const rows = await db.select().from(orders).where(eq(orders.candidateId, req.auth?.sub ?? "")).orderBy(asc(orders.createdAt));
    res.json({ orders: await viewsFor(db, rows) });
  });
  return router;
}

export function ordersRouter(deps: PayDeps): Router {
  const router = Router();
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  router.get("/:orderId", requireRole("candidate", "controller"), async (req, res) => {
    const orderId = String(req.params["orderId"]);
    if (!UUID.test(orderId)) throw notFound("ORDER_NOT_FOUND", "not found");
    // A candidate only ever sees their own order; a controller sees any.
    const where = req.auth?.role === "candidate" ? and(eq(orders.orderId, orderId), eq(orders.candidateId, req.auth.sub)) : eq(orders.orderId, orderId);
    const rows = await deps.db.select().from(orders).where(where);
    const [view] = await viewsFor(deps.db, rows);
    if (!view) throw notFound("ORDER_NOT_FOUND", "not found");
    res.json(view);
  });

  router.post("/:orderId/pay", requireRole("candidate"), async (req, res) => {
    const orderId = String(req.params["orderId"]);
    if (!UUID.test(orderId)) throw notFound("ORDER_NOT_FOUND", "not found");
    res.json(await payOrder(deps, orderId, req.auth?.sub ?? ""));
  });
  return router;
}

import { Router } from "express";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { notificationsApi } from "@ph/contracts";
import { logger, notFound, parse, unauthorized } from "@ph/platform";
import { sameKey } from "../domain/receipt.js";
import { markDelivered, markFailed } from "../usecases/transitions.js";

type Channel = "sms" | "whatsapp";

/** Delivery receipts from the vendors. Not a user route: the shared key header is the whole credential. */
export function vendorsRouter(db: NodePgDatabase, key: string): Router {
  const router = Router();
  const handler = (channel: Channel): import("express").RequestHandler => async (req, res) => {
    if (!sameKey(req.header("x-vendor-key"), key)) throw unauthorized("a valid vendor key is required");
    const receipt = parse(notificationsApi.VendorReceiptSchema, req.body);
    const { rows } = await db.execute<{ delivery_id: string }>(sql`
      select delivery_id from deliveries where client_ref = ${receipt.clientRef} and channel = ${channel}`);
    const row = rows[0];
    if (!row) throw notFound("DELIVERY_NOT_FOUND", "no delivery with this reference");
    const applied = receipt.status === "delivered" ? await markDelivered(db, receipt.clientRef) : (await markFailed(db, row.delivery_id), true);
    logger.info({ channel, status: receipt.status, applied }, "receipt handled");
    res.json({ ok: true, applied });
  };
  router.post("/vendors/sms/receipts", handler("sms"));
  router.post("/vendors/whatsapp/receipts", handler("whatsapp"));
  return router;
}

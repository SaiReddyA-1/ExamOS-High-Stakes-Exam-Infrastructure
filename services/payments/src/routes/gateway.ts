import { createHmac, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { paymentsApi } from "@ph/contracts";
import { badRequest, parse, unauthorized } from "@ph/platform";
import { receiveCallback } from "../usecases/receive-callback.js";

function rawBodyOf(req: Request): Buffer {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!Buffer.isBuffer(raw)) throw badRequest("RAW_BODY_MISSING", "request body was not captured");
  return raw;
}

function signatureMatches(secret: string, raw: Buffer, header: string | undefined): boolean {
  if (header === undefined) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(raw).digest("hex"));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function gatewayRouter(db: NodePgDatabase, secret: string): Router {
  const router = Router();
  // Public route: no token, the HMAC over the raw bytes is the authentication.
  router.post("/callback", async (req, res) => {
    if (!signatureMatches(secret, rawBodyOf(req), req.header("x-gateway-signature"))) throw unauthorized("invalid signature");
    const body = parse(paymentsApi.GatewayCallbackSchema, req.body);
    const result = await receiveCallback(db, body);
    res.json({ received: true, duplicate: result.duplicate });
  });
  return router;
}

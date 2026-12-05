import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { requireRole, unauthorized } from "@ph/platform";
import { mySeat } from "../usecases/views.js";

/** Candidate routes: always scoped to the token's subject. */
export function meRouter(db: NodePgDatabase): Router {
  const r = Router();
  r.use(requireRole("candidate"));
  r.get("/seat", async (req, res) => {
    if (!req.auth) throw unauthorized();
    res.json(await mySeat(db, req.auth.sub));
  });
  return r;
}

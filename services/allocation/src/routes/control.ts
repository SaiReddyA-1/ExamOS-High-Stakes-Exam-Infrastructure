import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { allocationApi } from "@ph/contracts";
import { parse, requireRole } from "@ph/platform";
import { syntheticLoad } from "../usecases/synthetic-load.js";

/** Test-only routes, mounted only with CONTROL_API=on. */
export function controlRouter(db: NodePgDatabase): Router {
  const r = Router();
  r.use(requireRole("controller"));
  r.post("/synthetic-load", async (req, res) => {
    res.json(await syntheticLoad(db, parse(allocationApi.SyntheticLoadRequestSchema, req.body)));
  });
  return r;
}

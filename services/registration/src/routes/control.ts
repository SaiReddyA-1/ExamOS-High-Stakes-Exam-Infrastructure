import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registrationApi } from "@ph/contracts";
import { parse, requireRole } from "@ph/platform";
import { createBulkApplicants } from "../usecases/bulk-applicants.js";

/** Mounted next to the platform's /control routes, only when CONTROL_API is on. */
export function bulkControlRouter(db: NodePgDatabase): Router {
  const router = Router();
  router.post("/bulk-applicants", requireRole("controller"), async (req, res) => {
    res.json(await createBulkApplicants(db, parse(registrationApi.BulkApplicantsRequestSchema, req.body)));
  });
  return router;
}

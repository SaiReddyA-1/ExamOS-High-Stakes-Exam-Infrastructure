import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registrationApi } from "@ph/contracts";
import { badRequest, parse, signToken } from "@ph/platform";
import { submitApplication } from "../usecases/submit-application.js";

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export function applicationsRouter(db: NodePgDatabase): Router {
  const router = Router();
  // Public: anyone may apply. The Idempotency-Key makes a retry harmless.
  router.post("/", async (req, res) => {
    const key = req.header("idempotency-key");
    if (key === undefined || !KEY_PATTERN.test(key)) throw badRequest("IDEMPOTENCY_KEY_REQUIRED", "send an Idempotency-Key header of 8 to 100 letters, digits or . _ : -");
    const input = parse(registrationApi.CreateApplicationRequestSchema, req.body);
    const result = await submitApplication(db, key, input);
    if (result.replayed) res.setHeader("idempotent-replayed", "true");
    res.status(201).json({ candidateId: result.candidateId, token: signToken({ sub: result.candidateId, role: "candidate" }) });
  });
  return router;
}

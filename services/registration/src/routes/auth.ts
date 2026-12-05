import { Router } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registrationApi } from "@ph/contracts";
import { parse } from "@ph/platform";
import type { LimiterSettings } from "../auth/login-limiter.js";
import { login } from "../usecases/login.js";

export function authRouter(db: NodePgDatabase, settings: LimiterSettings): Router {
  const router = Router();
  // Public: the login itself, protected by the failed-attempt limiter (per id and per address).
  router.post("/login", async (req, res) => {
    const body = parse(registrationApi.LoginRequestSchema, req.body);
    res.json(await login(db, settings, body, req.ip ?? "unknown"));
  });
  return router;
}

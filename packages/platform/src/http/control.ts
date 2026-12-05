import { Router } from "express";
import type pg from "pg";
import { ClockRequestSchema, FaultPlanSchema } from "@ph/contracts";
import { clock } from "../clock.js";
import { getFaultPlan, setFaultPlan } from "../faults.js";
import { runResetHooks } from "../invariants.js";
import { logger } from "../logger.js";
import { requireRole } from "./auth.js";
import type { MgmtClient } from "./mgmt.js";
import { dlqOf } from "./service-queues.js";
import { parse } from "./validate.js";

export interface ControlDeps {
  pool: pg.Pool;
  queues: string[];
  mgmt: MgmtClient;
  /** tables to truncate; default is every table in the public schema */
  resetTables?: string[];
}

async function tablesToTruncate(pool: pg.Pool, only?: string[]): Promise<string[]> {
  if (only) return only;
  const { rows } = await pool.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  return rows.map((r) => r.tablename);
}

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export function controlRouter(deps: ControlDeps): Router {
  const router = Router();
  router.use(requireRole("controller"));

  router.post("/clock", async (req, res) => {
    const body = parse(ClockRequestSchema, req.body);
    if ("advanceMs" in body) await clock.advance(body.advanceMs);
    else if ("setTo" in body) await clock.setTo(body.setTo);
    else await clock.setOffset(0);
    res.json({ offsetMs: clock.offset(), now: clock.iso() });
  });

  router.put("/faults", async (req, res) => {
    const plan = parse(FaultPlanSchema, req.body ?? {});
    await setFaultPlan(plan);
    res.json(plan);
  });

  router.get("/faults", async (_req, res) => {
    res.json(await getFaultPlan());
  });

  // Purges only this service's queues, truncates its tables, calls the registered reset hooks and puts
  // the business clock back to real time (offset 0; the key is shared by every process of the slot or stack).
  // The fault plan is left alone: clear it with PUT /control/faults {}.
  router.post("/reset", async (_req, res) => {
    for (const q of deps.queues) {
      await deps.mgmt.purge(q);
      await deps.mgmt.purge(dlqOf(q));
    }
    const tables = await tablesToTruncate(deps.pool, deps.resetTables);
    if (tables.length > 0) {
      await deps.pool.query(`TRUNCATE ${tables.map(quoteIdent).join(", ")} RESTART IDENTITY CASCADE`);
    }
    await runResetHooks();
    await clock.setOffset(0);
    logger.info({ tables: tables.length, queues: deps.queues.length }, "service reset");
    res.json({ reset: true, tables: tables.length });
  });

  return router;
}

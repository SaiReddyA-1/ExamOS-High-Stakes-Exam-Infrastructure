import express, { Router, type Express } from "express";
import type { ZodType } from "zod";
import { errorHandler, newTraceId, notFoundHandler, requireRole, runInTrace, type Config } from "@ph/platform";
import type { Ledger } from "./ledger.js";

const TRACE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Express app with the trace header, /health and the shared error handler. Business routes are added by the caller before `finishSimApp`. */
export function createSimApp(config: Config): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const incoming = req.header("x-trace-id");
    const traceId = incoming !== undefined && TRACE_ID_PATTERN.test(incoming) ? incoming : newTraceId();
    res.setHeader("x-trace-id", traceId);
    runInTrace(traceId, next);
  });
  app.use(express.json({ limit: config.JSON_BODY_LIMIT }));
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: config.SERVICE_NAME });
  });
  return app;
}

export function finishSimApp(app: Express): void {
  app.use(notFoundHandler);
  app.use(errorHandler);
}

export interface ControlHooks<F> {
  schema: ZodType<F>;
  getFaults(): F;
  setFaults(faults: F): void;
  /** Clears state; `seed` is the runner's run seed (random faults are decided from it). */
  reset(seed: number | undefined): void;
  ledger: Ledger<object>;
}

/**
 * /control/faults (replace and read), /control/reset and /control/ledger. Mounted only when CONTROL_API is on.
 * Simulators have no accounts of their own, so the routes need the controller token like the services do.
 */
export function controlRouter<F>(hooks: ControlHooks<F>): Router {
  const router = Router();
  router.use(requireRole("controller"));
  router.put("/faults", (req, res) => {
    const faults = hooks.schema.parse(req.body ?? {});
    hooks.setFaults(faults);
    res.json(hooks.getFaults());
  });
  router.get("/faults", (_req, res) => {
    res.json(hooks.getFaults());
  });
  router.post("/reset", (req, res) => {
    const seed = (req.body as { seed?: unknown } | undefined)?.seed;
    hooks.reset(typeof seed === "number" && Number.isInteger(seed) ? seed : undefined);
    res.json({ reset: true });
  });
  router.get("/ledger", (_req, res) => {
    res.json({ items: hooks.ledger.list() });
  });
  return router;
}

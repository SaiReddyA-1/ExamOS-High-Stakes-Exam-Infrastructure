import express, { type Express, type RequestHandler } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { Config } from "../config.js";
import { newTraceId, runInTrace } from "../trace.js";
import { buildBusDeps } from "../runtime.js";
import { controlRouter } from "./control.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { createMgmtClient } from "./mgmt.js";
import { opsRouter } from "./ops.js";
import { queuesOf } from "./service-queues.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  db: NodePgDatabase;
  /** The service mounts its own routers here, before the 404 and error handlers. */
  routes?: (app: Express) => void;
  /** Overrides the queue list looked up by service name (tests). */
  queues?: string[];
  /** Overrides "every table in the public schema" for /control/reset. */
  resetTables?: string[];
}

const TRACE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

const traceMiddleware: RequestHandler = (req, res, next) => {
  const incoming = req.header("x-trace-id");
  const traceId = incoming !== undefined && TRACE_ID_PATTERN.test(incoming) ? incoming : newTraceId();
  res.setHeader("x-trace-id", traceId);
  runInTrace(traceId, next);
};

/** JSON body, trace middleware, /health, /ops, /control (when CONTROL_API=on), the service's routes, 404 and error handler. */
export function createApp(deps: AppDeps): Express {
  const { config } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.locals.busDeps = buildBusDeps(config, deps.pool, deps.db);
  app.use(traceMiddleware);
  app.use(express.json({ limit: config.JSON_BODY_LIMIT }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: config.SERVICE_NAME });
  });

  const queues = queuesOf(config.SERVICE_NAME, deps.queues);
  const mgmt = createMgmtClient(config);
  app.use("/ops", opsRouter({ service: config.SERVICE_NAME, pool: deps.pool, queues, mgmt }));
  if (config.CONTROL_API) {
    app.use("/control", controlRouter({ pool: deps.pool, queues, mgmt, resetTables: deps.resetTables }));
  }

  deps.routes?.(app);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

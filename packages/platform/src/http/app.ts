import type { IncomingMessage } from "node:http";
import express, { type Express, type Request, type RequestHandler } from "express";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { clock } from "../clock.js";
import type { Config } from "../config.js";
import { logger } from "../logger.js";
import { currentTraceId, newTraceId, runInTrace } from "../trace.js";
import { readyCount } from "../bus/connection.js";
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

declare global {
  namespace Express {
    interface Request {
      /**
       * The exact bytes of a JSON body as received, for signature checks (HMAC over the raw body: gateway
       * callback, vendor receipts). Never re-serialise req.body for that: key order and spacing would differ.
       * An empty buffer when the request had no JSON body.
       */
      rawBody: Buffer;
    }
  }
}

const TRACE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const EMPTY = Buffer.alloc(0);

function keepRawBody(req: IncomingMessage, _res: unknown, buf: Buffer): void {
  (req as Request).rawBody = buf;
}

const defaultRawBody: RequestHandler = (req, _res, next) => {
  if (!Buffer.isBuffer(req.rawBody)) req.rawBody = EMPTY;
  next();
};

/** The route pattern (`/orders/:orderId`), never the path itself: paths can carry tokens such as a QR token. */
function routeOf(req: Request): string {
  const path: unknown = req.route?.path;
  return typeof path === "string" ? `${req.baseUrl}${path}` : "unmatched";
}

/**
 * One line per request when the response is finished: method, route pattern, status, duration. Ids only by
 * construction (no path, query or body). /health is polled by Docker every few seconds, so it logs at debug.
 */
const requestLog: RequestHandler = (req, res, next) => {
  const started = clock.realNow();
  const traceId = currentTraceId();
  res.on("finish", () => {
    const fields = { method: req.method, route: routeOf(req), status: res.statusCode, durationMs: clock.realNow() - started };
    runInTrace(traceId, () => (req.path === "/health" ? logger.debug(fields, "request") : logger.info(fields, "request")));
  });
  next();
};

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
  app.use(requestLog);
  app.use(express.json({ limit: config.JSON_BODY_LIMIT, verify: keepRawBody }));
  app.use(defaultRawBody);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: config.SERVICE_NAME });
  });

  const queues = queuesOf(config.SERVICE_NAME, deps.queues);
  const mgmt = createMgmtClient(config);
  const busDeps = app.locals.busDeps as ReturnType<typeof buildBusDeps>;
  app.use("/ops", opsRouter({ service: config.SERVICE_NAME, pool: deps.pool, queues, mgmt, readyCount: (q) => readyCount(busDeps, q) }));
  if (config.CONTROL_API) {
    app.use("/control", controlRouter({ pool: deps.pool, queues, mgmt, resetTables: deps.resetTables }));
  }

  deps.routes?.(app);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

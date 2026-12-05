import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { logger } from "../logger.js";
import { currentTraceId } from "../trace.js";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** 404 for a missing object or one the caller does not own; never reveals which. */
export function notFound(code = "NOT_FOUND", message = "not found"): HttpError {
  return new HttpError(404, code, message);
}

/** 409 with an optional machine-readable list of blockers. */
export function conflict(code: string, message: string, blockers?: unknown[]): HttpError {
  return new HttpError(409, code, message, blockers ? { blockers } : {});
}

export const badRequest = (code: string, message: string): HttpError => new HttpError(400, code, message);
export const unauthorized = (message = "authentication required"): HttpError => new HttpError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "not allowed"): HttpError => new HttpError(403, "FORBIDDEN", message);

interface BodyParserError {
  type?: string;
}

interface Described {
  status: number;
  code: string;
  message: string;
  extra: Record<string, unknown>;
}

function describe(err: unknown): Described {
  if (err instanceof HttpError) return { status: err.status, code: err.code, message: err.message, extra: err.extra };
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return { status: 400, code: "VALIDATION", message: "request is not valid", extra: { details } };
  }
  const type = (err as BodyParserError | null)?.type;
  if (type === "entity.parse.failed") return { status: 400, code: "BAD_JSON", message: "body is not valid JSON", extra: {} };
  if (type === "entity.too.large") return { status: 413, code: "PAYLOAD_TOO_LARGE", message: "body is too large", extra: {} };
  return { status: 500, code: "INTERNAL", message: "internal error", extra: {} };
}

/** The stack for the log, without the "params:" line Drizzle adds to a failed query (it carries the values). */
export function stackWithoutParams(err: unknown): string {
  if (!(err instanceof Error)) return "non-error thrown";
  return (err.stack ?? err.message).split("\n").filter((line) => !line.startsWith("params:")).join("\n");
}

/** Last middleware: every error becomes { error: { code, message, traceId } }. Unknown errors give 500 INTERNAL. */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const d = describe(err);
  const traceId = currentTraceId();
  if (d.status >= 500) {
    logger.error({ path: req.path, method: req.method, err: stackWithoutParams(err) }, "request failed");
  } else {
    logger.warn({ path: req.path, method: req.method, status: d.status, code: d.code }, "request rejected");
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(d.status).json({ error: { code: d.code, message: d.message, traceId, ...d.extra } });
};

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(notFound("ROUTE_NOT_FOUND", "route not found"));

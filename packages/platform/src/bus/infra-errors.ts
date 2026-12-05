import { PermanentError } from "../errors.js";

// PostgreSQL: class 08 (connection exception), admin or crash shutdown, cannot connect now, too many connections.
const PG_CODES = new Set(["57P01", "57P02", "57P03", "53300"]);
// Node sockets and DNS.
const NET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]);
// Errors that carry no code: pg pool and client, ioredis, the AWS SDK's socket timeout.
const MESSAGES = [/timeout exceeded when trying to connect/i, /connection terminated/i, /is not queryable/i, /connection is closed/i];
const NAMES = new Set(["TimeoutError", "MaxRetriesPerRequestError"]);
const MAX_DEPTH = 6;

interface ErrorLike {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  cause?: unknown;
  errors?: unknown;
  $metadata?: { httpStatusCode?: unknown };
}

function matchesOne(e: ErrorLike): boolean {
  if (typeof e.code === "string") {
    if (NET_CODES.has(e.code) || PG_CODES.has(e.code)) return true;
    if (/^08[0-9A-Z]{3}$/.test(e.code)) return true;
  }
  const status = e.$metadata?.httpStatusCode;
  if (typeof status === "number" && status >= 500) return true;
  if (typeof e.name === "string" && NAMES.has(e.name)) return true;
  return typeof e.message === "string" && MESSAGES.some((re) => re.test(e.message as string));
}

/**
 * True when a handler failed because a dependency (PostgreSQL, Redis, object storage, the network) is
 * unavailable, not because of the message. Such a failure must not use up the message's attempts (audit E4):
 * a database outage longer than the retry tiers would otherwise move every in-flight message to its
 * dead-letter queue. Follows `cause` and AggregateError `errors`, because Drizzle wraps the pg error and
 * a refused connection to a host with two addresses is an AggregateError. A PermanentError never matches.
 */
export function isInfrastructureError(err: unknown): boolean {
  if (err instanceof PermanentError) return false;
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): boolean => {
    if (typeof value !== "object" || value === null || seen.has(value) || depth > MAX_DEPTH) return false;
    seen.add(value);
    const e = value as ErrorLike;
    if (matchesOne(e)) return true;
    if (visit(e.cause, depth + 1)) return true;
    return Array.isArray(e.errors) && e.errors.some((inner) => visit(inner, depth + 1));
  };
  return visit(err, 0);
}

import type pg from "pg";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pino from "pino";

/**
 * Everything the bus, outbox, relay and consume wrapper need from the rest of the platform,
 * passed in so this code never imports config, clock, logger or trace directly.
 */
export interface BusDeps {
  serviceName: string;
  amqpUrl: string;
  pool: pg.Pool;
  db: NodePgDatabase;
  logger: pino.Logger;
  /** Business time, stamps `occurredAt`. */
  now: () => Date;
  /** Technical time in ms (poll intervals, durations). */
  realNow: () => number;
  currentTraceId: () => string;
  withTrace: <T>(traceId: string, fn: () => Promise<T>) => Promise<T>;
  /** RETRY_TEST_TIER=1: every retry waits 1 s instead of 5, 30, 120 s. Tests only. Default false. */
  retryTestTier?: boolean;
  /** Fault injection (`crashPoint` from faults.ts). Called at "relay.after-publish" and "consume.after-handler". */
  crashPoint?: (name: string) => Promise<void>;
}

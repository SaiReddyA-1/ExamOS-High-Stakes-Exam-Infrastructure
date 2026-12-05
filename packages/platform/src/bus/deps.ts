import type pg from "pg";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pino from "pino";
import type { InflightMarks } from "./inflight.js";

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
  /** Events handled at once per events queue (EVENTS_PREFETCH). Default 4: the pool has 5 connections. */
  eventsPrefetch?: number;
  /**
   * Pause in ms (min, max) before an infrastructure failure is put back on its queue without counting an
   * attempt. Default 1,000 to 5,000; with retryTestTier 100 to 300.
   */
  infraRetryPauseMs?: [number, number];
  /** In-flight marks (Redis), so only a redelivery of a message whose handler had started counts as an attempt. */
  inflight?: InflightMarks;
  /** Fault injection (`crashPoint` from faults.ts). Called at "relay.after-publish" and "consume.after-handler". */
  crashPoint?: (name: string) => Promise<void>;
}

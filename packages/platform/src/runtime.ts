import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { createRedisInflight, type BusDeps } from "./bus/index.js";
import { clock, initClock } from "./clock.js";
import type { Config } from "./config.js";
import { setDbTimeouts, setDefaultPoolMax } from "./db.js";
import { crashPoint, initFaults } from "./faults.js";
import { initAuth } from "./http/auth.js";
import { logger, setLogLevel, setServiceName } from "./logger.js";
import { getRedis, initRedis } from "./redis.js";
import { configureOutbox } from "./outbox.js";
import { initStorage } from "./storage.js";
import { currentTraceId, withTrace } from "./trace.js";

/** Wires the process-wide modules (logger, clock, redis, storage, faults, auth) from the validated config. Call once at start. */
export function initPlatform(config: Config): void {
  setServiceName(config.SERVICE_NAME);
  setLogLevel(config.LOG_LEVEL);
  setDefaultPoolMax(config.DB_POOL_MAX);
  setDbTimeouts({
    connectMs: config.DB_CONNECT_TIMEOUT_MS,
    statementMs: config.DB_STATEMENT_TIMEOUT_MS,
    idleInTransactionMs: config.DB_IDLE_TX_TIMEOUT_MS,
  });
  initAuth(config.JWT_SECRET);
  initRedis(config.REDIS_URL);
  initClock({ mode: config.CLOCK_MODE, redis: getRedis });
  initFaults(config.SERVICE_NAME);
  initStorage({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
    bucketPrefix: config.S3_BUCKET_PREFIX,
    connectTimeoutMs: config.S3_CONNECT_TIMEOUT_MS,
    requestTimeoutMs: config.S3_REQUEST_TIMEOUT_MS,
  });
}

/**
 * The injected object the bus functions (startRelay, subscribeEvents, consumeJobs) take. It also
 * configures the outbox, so a process that only emits from HTTP routes or ticks can call emit at once.
 */
export function buildBusDeps(config: Config, pool: pg.Pool, db: NodePgDatabase): BusDeps {
  const deps: BusDeps = {
    serviceName: config.SERVICE_NAME,
    amqpUrl: config.RABBITMQ_URL,
    pool,
    db,
    logger,
    now: () => clock.now(),
    realNow: () => clock.realNow(),
    currentTraceId,
    withTrace,
    retryTestTier: config.RETRY_TEST_TIER,
    eventsPrefetch: config.EVENTS_PREFETCH,
    inflight: createRedisInflight(getRedis),
    crashPoint,
  };
  configureOutbox(deps);
  return deps;
}

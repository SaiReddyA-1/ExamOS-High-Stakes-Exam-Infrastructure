import { Redis } from "ioredis";
import { clock } from "./clock.js";
import { logger } from "./logger.js";

/** The process's Redis client. Set by initRedis; the database index comes from REDIS_URL. */
export let redis: Redis;

export function initRedis(url: string): Redis {
  redis = new Redis(url, { maxRetriesPerRequest: 3, enableOfflineQueue: true });
  redis.on("error", (err: Error) => logger.warn({ err: err.name }, "redis error"));
  return redis;
}

export function getRedis(): Redis | undefined {
  return redis;
}

/**
 * Fixed-window limiter, one window per real second. Returns true when the call is within the limit.
 * Errors from Redis are not swallowed: the caller decides what to do when the limiter is unavailable.
 */
export async function rateLimit(key: string, limitPerSecond: number): Promise<boolean> {
  const window = Math.floor(clock.realNow() / 1000);
  const redisKey = `ph:rl:${key}:${window}`;
  const results = await redis.multi().incr(redisKey).expire(redisKey, 3).exec();
  const count = Number(results?.[0]?.[1] ?? 0);
  return count <= limitPerSecond;
}

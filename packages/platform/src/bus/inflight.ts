import type { Redis } from "ioredis";

/**
 * Marks "a handler started on this message". The consume wrapper sets the mark before the handler runs and
 * clears it once the message is settled. When the broker redelivers a message (its consumer died or its
 * channel closed), the mark tells the two cases apart: set means a handler was running on it, so the
 * delivery counts as an attempt (a message that kills the process reaches the dead-letter queue after 5);
 * not set means it was only prefetched, so it is handled normally and costs nothing. Without marks every
 * redelivery would count, and innocent messages prefetched next to a poison message would be dead-lettered.
 */
export interface InflightMarks {
  start(key: string): Promise<void>;
  finish(key: string): Promise<void>;
  /** True when the mark is set, or when it cannot be read (count rather than loop forever). */
  started(key: string): Promise<boolean>;
}

const MARK_TTL_SECONDS = 600;
const REDIS_LIMIT_MS = 500;

function within<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), REDIS_LIMIT_MS);
    timer.unref();
  });
  return Promise.race([promise.catch(() => fallback), limit]).finally(() => clearTimeout(timer));
}

/** Marks in this process's Redis DB (one per slot), each expiring after 10 minutes. Best effort with a 500 ms limit per call. */
export function createRedisInflight(redis: () => Redis | undefined): InflightMarks {
  const keyOf = (key: string): string => `ph:inflight:${key}`;
  return {
    async start(key) {
      const client = redis();
      if (client) await within(client.set(keyOf(key), "1", "EX", MARK_TTL_SECONDS).then(() => undefined), undefined);
    },
    async finish(key) {
      const client = redis();
      if (client) await within(client.del(keyOf(key)).then(() => undefined), undefined);
    },
    async started(key) {
      const client = redis();
      if (!client) return true;
      return within(client.exists(keyOf(key)).then((n) => n > 0), true);
    },
  };
}

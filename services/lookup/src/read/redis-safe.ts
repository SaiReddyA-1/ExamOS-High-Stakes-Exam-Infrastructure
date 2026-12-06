import { redis } from "@ph/platform";

/** Redis calls that give up after `ms` real milliseconds. A slow or absent Redis is a miss, never a stalled request. */
export async function withinMs<T>(ms: number, run: () => Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([run().catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export const redisClient = () => redis;

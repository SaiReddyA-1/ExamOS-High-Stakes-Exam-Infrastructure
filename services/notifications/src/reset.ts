import { redis } from "@ph/platform";

/** After /control/reset has emptied the tables: forget the limiter counters of this slot. */
export function notificationsReset(): () => Promise<void> {
  return async () => {
    const keys = await redis.keys("ph:rl:notify.*");
    if (keys.length > 0) await redis.del(...keys);
  };
}

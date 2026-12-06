import { clock, logger, redis } from "@ph/platform";
import type { LookupSettings } from "../config.js";
import { withinMs } from "./redis-safe.js";

export const failKey = (id: string): string => `lf:${id}`;

/** Used only while Redis does not answer, so a Redis outage does not switch the limit off. Real time. */
const local = new Map<string, { count: number; until: number }>();

function localCount(id: string): number {
  const hit = local.get(id);
  if (!hit) return 0;
  if (hit.until < clock.realNow()) {
    local.delete(id);
    return 0;
  }
  return hit.count;
}

export function localFailures(id: string): number {
  return localCount(id);
}

/** Counts one failed pair for this id. The window starts at the first failure and is not extended by later ones. */
export async function recordFailure(settings: LookupSettings, id: string): Promise<void> {
  const done = await withinMs(settings.LOOKUP_REDIS_TIMEOUT_MS, async () => {
    const key = failKey(id);
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, settings.LOOKUP_FAIL_WINDOW_SECONDS);
    return true;
  });
  if (done !== true) {
    logger.warn("redis unavailable for the failed-attempt counter, counting in memory");
    const hit = local.get(id);
    local.set(id, { count: (hit && hit.until >= clock.realNow() ? hit.count : 0) + 1, until: clock.realNow() + settings.LOOKUP_FAIL_WINDOW_SECONDS * 1000 });
  }
}

export async function clearFailures(id: string): Promise<void> {
  local.delete(id);
  await withinMs(150, () => redis.del(failKey(id)));
}

export function clearLocalFailures(): void {
  local.clear();
}

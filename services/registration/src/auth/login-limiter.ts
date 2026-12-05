import { redis } from "@ph/platform";

export interface LimiterSettings {
  failLimit: number;
  windowSeconds: number;
  ipFailLimit: number;
  sprayAlertIds: number;
}

const idKey = (id: string): string => `ph:login:fail:id:${id.toLowerCase()}`;
const ipKey = (ip: string): string => `ph:login:fail:ip:${ip}`;
const SPRAY_SET = "ph:login:spray:ids";
const SPRAY_ALERTED = "ph:login:spray:alerted";

/** True when this id or this address already used up its failures in the window. Real time: Redis key expiry. */
export async function isBlocked(settings: LimiterSettings, id: string, ip: string): Promise<boolean> {
  const [byId, byIp] = await redis.mget(idKey(id), ipKey(ip));
  return Number(byId ?? 0) >= settings.failLimit || Number(byIp ?? 0) >= settings.ipFailLimit;
}

async function bump(key: string, windowSeconds: number): Promise<void> {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSeconds);
}

/**
 * Counts one failure for the id and the address. Returns true when failures across many different ids
 * (one person trying many dates of birth) reached the alert threshold and no alert was raised in this window yet.
 */
export async function recordFailure(settings: LimiterSettings, id: string, ip: string): Promise<boolean> {
  await bump(idKey(id), settings.windowSeconds);
  await bump(ipKey(ip), settings.windowSeconds);
  await redis.sadd(SPRAY_SET, id.toLowerCase());
  await redis.expire(SPRAY_SET, settings.windowSeconds);
  const distinct = await redis.scard(SPRAY_SET);
  if (distinct < settings.sprayAlertIds) return false;
  const first = await redis.set(SPRAY_ALERTED, "1", "EX", settings.windowSeconds, "NX");
  return first === "OK";
}

export async function clearFailures(id: string): Promise<void> {
  await redis.del(idKey(id));
}

/** Test and reset hook: forget every limiter key of this slot. */
export async function clearAllLimiterKeys(): Promise<void> {
  const keys = await redis.keys("ph:login:*");
  if (keys.length > 0) await redis.del(...keys);
}

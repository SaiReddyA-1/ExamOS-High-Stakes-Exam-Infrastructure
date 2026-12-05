import { clock } from "./clock.js";
import { logger } from "./logger.js";
import { redis } from "./redis.js";

export const FAULT_PLAN_KEY = "ph:faults";
const COUNT_PREFIX = "ph:faults:count:";
const FIRED_PREFIX = "ph:faults:fired:";
const CACHE_MS = 200;

interface Plan {
  crashPoint?: string;
  afterJobs?: number;
  service?: string;
}

let serviceName = "unknown";
let cached: { at: number; plan: Plan | null } | undefined;

export function initFaults(service: string): void {
  serviceName = service;
  cached = undefined;
}

async function readPlan(): Promise<Plan | null> {
  const now = clock.realNow();
  if (cached && now - cached.at < CACHE_MS) return cached.plan;
  const raw = await redis.get(FAULT_PLAN_KEY);
  const plan = raw === null ? null : (JSON.parse(raw) as Plan);
  cached = { at: now, plan };
  return plan;
}

/** Called by PUT /control/faults so a new plan starts with fresh counters. */
export async function setFaultPlan(plan: Record<string, unknown>): Promise<void> {
  const keys = await redis.keys(`${COUNT_PREFIX}*`);
  const fired = await redis.keys(`${FIRED_PREFIX}*`);
  const stale = [...keys, ...fired];
  if (stale.length > 0) await redis.del(...stale);
  await redis.set(FAULT_PLAN_KEY, JSON.stringify(plan));
  cached = undefined;
}

export async function getFaultPlan(): Promise<Record<string, unknown>> {
  const raw = await redis.get(FAULT_PLAN_KEY);
  return raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

/**
 * Kills this process with SIGKILL when the fault plan names this point. With `afterJobs: n` the first n visits pass
 * and the next one dies. Only one process of the slot dies: it claims the plan with SET NX, then removes it.
 */
export async function crashPoint(name: string): Promise<void> {
  let plan: Plan | null;
  try {
    plan = await readPlan();
  } catch {
    return; // no Redis means no fault plan
  }
  if (!plan || plan.crashPoint !== name) return;
  if (plan.service !== undefined && plan.service !== serviceName) return;
  const visits = await redis.incr(`${COUNT_PREFIX}${name}`);
  if (visits <= (plan.afterJobs ?? 0)) return;
  const won = await redis.set(`${FIRED_PREFIX}${name}`, "1", "NX");
  if (won !== "OK") return;
  await redis.del(FAULT_PLAN_KEY);
  logger.warn({ crashPoint: name }, "crash point reached, killing process");
  process.kill(process.pid, "SIGKILL");
}

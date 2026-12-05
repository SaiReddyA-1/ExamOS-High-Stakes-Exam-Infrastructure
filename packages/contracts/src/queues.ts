/** Topic exchange for every event. Routing key `<type>.v<version>`. */
export const EVENTS_EXCHANGE = "ph.events";

/** Direct exchange for every job. Routing key = queue name. */
export const JOBS_EXCHANGE = "ph.jobs";

export const JOB_QUEUES = [
  "allocation.jobs",
  "admitcard.generate",
  "scanning.ingest",
  "scoring.jobs",
  "notify.sms",
  "notify.whatsapp",
  "notify.webhook",
] as const;

/** A work queue that `enqueue` and `consumeJobs` accept. */
export type QueueName = (typeof JOB_QUEUES)[number];

export const SERVICE_NAMES = [
  "registration",
  "payments",
  "allocation",
  "admitcard",
  "scanning",
  "scoring",
  "lookup",
  "notifications",
] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];

/**
 * `x-max-priority` per job queue. Queue arguments must be identical every time a queue is declared,
 * so they live here and nowhere else. Queues not listed have no priorities.
 */
export const QUEUE_MAX_PRIORITY: Readonly<Partial<Record<QueueName, number>>> = {
  "admitcard.generate": 10,
  "scoring.jobs": 10,
  "notify.sms": 10,
  "notify.whatsapp": 10,
};

export const DEFAULT_MAX_ATTEMPTS = 5;

/** Each service has one events queue, bound to the routing keys it consumes. */
export function eventsQueueFor(serviceName: string): string {
  return `${serviceName}.events`;
}

export function dlqFor(queue: string): string {
  return `${queue}.dlq`;
}

/** Envelope `type` of a job on `queue`. */
export function jobTypeFor(queue: QueueName): string {
  return `job.${queue}`;
}

export type WaitTier = "ph.wait.1s" | "ph.wait.5s" | "ph.wait.30s" | "ph.wait.120s";

/**
 * Wait tiers: a fanout exchange and a queue of the same name, with a message TTL and the default
 * exchange as dead-letter exchange. A message republished here with routing key = its original
 * queue name returns to that queue alone when the TTL expires. The 1 s tier exists for tests only.
 */
export const WAIT_TIERS: readonly { name: WaitTier; ttlMs: number }[] = [
  { name: "ph.wait.1s", ttlMs: 1_000 },
  { name: "ph.wait.5s", ttlMs: 5_000 },
  { name: "ph.wait.30s", ttlMs: 30_000 },
  { name: "ph.wait.120s", ttlMs: 120_000 },
];

/**
 * The wait before the next try, after attempt number `attempt` (1-based) failed:
 * 5 s, 30 s, then 120 s for every later attempt. `testTier` (RETRY_TEST_TIER=1) makes every wait 1 s.
 */
export function waitTierFor(attempt: number, testTier = false): WaitTier {
  if (testTier) return "ph.wait.1s";
  if (attempt <= 1) return "ph.wait.5s";
  if (attempt === 2) return "ph.wait.30s";
  return "ph.wait.120s";
}

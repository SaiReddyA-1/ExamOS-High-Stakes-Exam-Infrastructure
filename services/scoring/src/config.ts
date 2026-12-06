import { z } from "zod";
import { loadConfig, type Config } from "@ph/platform";

// Scoring's own tunables. The platform schema is fixed, so these are read here, once, with the same zod rule.
const ScoringEnvSchema = z.object({
  /** approve: publishAt must be at least this far ahead of business now */
  PUBLISH_MIN_LEAD_MS: z.coerce.number().int().nonnegative().default(60_000),
  /** sheets per rescore chunk job */
  RESCORE_CHUNK_SIZE: z.coerce.number().int().min(1).max(5_000).default(500),
  /** real time after which a pending chunk counts as lost (only re-enqueued when its queue is idle or its lease expired) */
  CHUNK_STALE_MS: z.coerce.number().int().min(1_000).default(120_000),
  /** real-time interval of the worker ticks (chunk sweeper, waiting pipeline steps) */
  SCORING_TICK_MS: z.coerce.number().int().min(100).default(3_000),
  /** real time a normalise step may wait for completeness before it fails with an ops.alert */
  STEP_WAIT_LIMIT_MS: z.coerce.number().int().min(1_000).default(1_800_000),
  /** how often the sweeper re-enqueues one lost chunk before it fails the chunk and the run with an ops.alert */
  CHUNK_MAX_SWEEPS: z.coerce.number().int().min(1).default(5),
  /** prefetch of scoring.jobs per worker process */
  SCORING_JOBS_PREFETCH: z.coerce.number().int().min(1).max(50).default(2),
});

export type ScoringConfig = Config & z.infer<typeof ScoringEnvSchema>;

export function loadScoringConfig(env: NodeJS.ProcessEnv = process.env): ScoringConfig {
  const parsed = ScoringEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return { ...loadConfig(env), ...parsed.data };
}

import { z } from "zod";

// Settings only this service reads, with production-like defaults; docker-compose.yml and .env.example list them too.
const SettingsSchema = z.object({
  // Keyed hash of the date of birth. A development value is the default; a real deployment sets its own.
  LOOKUP_PEPPER: z.string().min(1).default("dev-only-lookup-pepper"),
  // Failed attempts allowed per candidate id in the window (the same rule as login).
  LOOKUP_FAIL_LIMIT: z.coerce.number().int().min(1).default(5),
  LOOKUP_FAIL_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),
  // Time a cached result entry may live. The key carries the revision number, so entries never go stale.
  LOOKUP_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).default(600),
  // Longest wait for Redis before a read falls back to PostgreSQL (real milliseconds).
  LOOKUP_REDIS_TIMEOUT_MS: z.coerce.number().int().min(20).default(150),
  // How long the published revisions list is kept in memory (real milliseconds).
  LOOKUP_REVISIONS_TTL_MS: z.coerce.number().int().min(0).default(1_000),
  // Insert size when a snapshot is loaded.
  LOOKUP_SNAPSHOT_BATCH: z.coerce.number().int().min(1).max(5_000).default(5_000),
  // Public proof page: how long the aggregated self-check summary is reused.
  LOOKUP_INVARIANTS_TTL_MS: z.coerce.number().int().min(0).default(5_000),
  LOOKUP_INVARIANTS_TIMEOUT_MS: z.coerce.number().int().min(100).default(2_000),
});

export type LookupSettings = z.infer<typeof SettingsSchema>;

export function loadLookupSettings(env: NodeJS.ProcessEnv = process.env): LookupSettings {
  const parsed = SettingsSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid lookup settings: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return parsed.data;
}

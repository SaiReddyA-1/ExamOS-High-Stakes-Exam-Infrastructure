import { z } from "zod";

// Scanning-only settings. The platform config owns the shared variables; these have production-like defaults
// and are the knobs scenarios change. The demo values are dev-only keys (see the README table of demo values).
const ScanningEnvSchema = z.object({
  HUB_API_KEY: z.string().min(1).default("dev-only-hub-key"),
  CENTRE_API_KEY: z.string().min(1).default("dev-only-centre-key"),
  /** sheets stored but not yet read; above this the upload route answers 503 */
  INGEST_BACKLOG_LIMIT: z.coerce.number().int().min(1).default(5000),
  /** largest sheet a manifest may declare */
  MAX_SHEET_BYTES: z.coerce.number().int().min(1024).default(8 * 1024 * 1024),
  INGEST_PREFETCH: z.coerce.number().int().min(1).max(50).default(8),
});

export type ScanningConfig = z.infer<typeof ScanningEnvSchema>;

export function loadScanningConfig(env: NodeJS.ProcessEnv = process.env): ScanningConfig {
  const parsed = ScanningEnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`invalid scanning configuration: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  return parsed.data;
}

export const BUCKET = "sheets";
export const INCOMING_PREFIX = "sheets-incoming/";
export const sheetKey = (sha256: string): string => `sheets/${sha256}`;

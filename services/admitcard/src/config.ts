import { z } from "zod";

// Settings only this service reads. The platform config does not know them, so they are parsed here with
// defaults that match the production-like values; docker-compose.yml and .env.example list them too.
const SettingsSchema = z.object({
  // The QR code on a card points at `<PUBLIC_BASE_URL>/verify/<qrToken>`.
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:8080"),
  ADMITCARD_PREFETCH: z.coerce.number().int().min(1).max(50).default(4),
  // A pending job is looked at by the sweeper only after this many seconds of real time.
  // At least 10: queue depths from the management API are up to 5 seconds old, so a shorter window could see a full queue as empty.
  ADMITCARD_SWEEP_STALE_SECONDS: z.coerce.number().int().min(10).default(120),
  ADMITCARD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(250).default(15_000),
});

export type AdmitcardSettings = z.infer<typeof SettingsSchema>;

export function loadAdmitcardSettings(env: NodeJS.ProcessEnv = process.env): AdmitcardSettings {
  const parsed = SettingsSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid admitcard settings: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return { ...parsed.data, PUBLIC_BASE_URL: parsed.data.PUBLIC_BASE_URL.replace(/\/+$/, "") };
}

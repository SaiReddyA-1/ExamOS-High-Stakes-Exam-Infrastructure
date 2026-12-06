import { z } from "zod";

// Settings only this service reads, with production-like defaults; docker-compose.yml and .env.example list them too.
const SettingsSchema = z.object({
  // The link in every message points here. Messages carry the candidate id and this link, nothing else.
  PUBLIC_BASE_URL: z.url().default("http://localhost:8080"),
  SIM_SMS_URL: z.url().default("http://localhost:4102"),
  SIM_WHATSAPP_URL: z.url().default("http://localhost:4103"),
  // Shared secret of the vendor receipt endpoints (header x-vendor-key).
  VENDOR_RECEIPT_KEY: z.string().min(1).default("dev-only-vendor-key"),
  // Which channel a worker process serves: sms, whatsapp or webhook.
  CHANNEL: z.enum(["sms", "whatsapp", "webhook"]).optional(),
  // Messages one worker holds at a time (the limiter makes them wait their turn).
  NOTIFY_PREFETCH: z.coerce.number().int().min(1).max(100).default(20),
  // The shared limiter: messages per real second across every worker of the channel.
  NOTIFY_SMS_RATE_PER_SECOND: z.coerce.number().int().min(1).default(100),
  NOTIFY_WHATSAPP_RATE_PER_SECOND: z.coerce.number().int().min(1).default(80),
  // Business time a vendor has to confirm delivery before the candidate is tried on the other channel.
  NOTIFY_SMS_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
  NOTIFY_WHATSAPP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(6 * 60 * 60 * 1000),
  // Real time limit of one vendor call.
  NOTIFY_VENDOR_TIMEOUT_MS: z.coerce.number().int().min(200).default(3000),
  // A `sending` row is taken over by another worker only after this many real seconds (longer than a vendor call, and not longer than the first broker retry wait).
  NOTIFY_TAKEOVER_SECONDS: z.coerce.number().int().min(4).default(5),
  // Tries of one delivery on one channel before it is marked failed and the other channel is used.
  NOTIFY_MAX_SEND_ATTEMPTS: z.coerce.number().int().min(1).default(5),
  // Circuit breaker: after this many vendor failures in a row a worker waits before it calls the vendor again.
  NOTIFY_BREAKER_FAILURES: z.coerce.number().int().min(1).default(5),
  NOTIFY_BREAKER_PAUSE_MS: z.coerce.number().int().min(100).default(30_000),
  // Ticks of the api process (real milliseconds).
  NOTIFY_TICK_MS: z.coerce.number().int().min(100).default(500),
  // Poll the vendor for deliveries that have not been confirmed, at most this often per delivery (real seconds).
  NOTIFY_POLL_AFTER_SECONDS: z.coerce.number().int().min(1).default(30),
  // A queued or sending delivery is looked at by the sweeper only after this many real seconds (at least 10).
  NOTIFY_SWEEP_STALE_SECONDS: z.coerce.number().int().min(10).default(120),
  // Notifications created per transaction when a revision is planned, and deliveries created per dispatch round.
  NOTIFY_BATCH: z.coerce.number().int().min(1).max(5000).default(2000),
});

export type NotifySettings = z.infer<typeof SettingsSchema>;

export function loadNotifySettings(env: NodeJS.ProcessEnv = process.env): NotifySettings {
  const parsed = SettingsSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid notifications settings: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return { ...parsed.data, PUBLIC_BASE_URL: parsed.data.PUBLIC_BASE_URL.replace(/\/+$/, "") };
}

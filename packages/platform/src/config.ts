import { z } from "zod";

const boolFlag = (fallback: boolean) =>
  z.enum(["true", "false", "on", "off"]).default(fallback ? "true" : "false").transform((v) => v === "true" || v === "on");

const EnvSchema = z.object({
  SERVICE_NAME: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  // Simulators have no database, so this one is optional.
  DATABASE_URL: z.string().min(1).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  RABBITMQ_URL: z.string().min(1),
  RABBITMQ_MGMT_URL: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_FORCE_PATH_STYLE: boolFlag(true),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_PREFIX: z.string().default(""),
  JWT_SECRET: z.string().min(1),
  CLOCK_MODE: z.enum(["system", "controllable"]).default("system"),
  CONTROL_API: boolFlag(false),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  JSON_BODY_LIMIT: z.string().min(1).default("1mb"),
  // Events delivered to one process at a time. Default 4 keeps one of the 5 pooled connections free for HTTP,
  // the relay and ticks; lookup-projector (no HTTP) runs with 20.
  EVENTS_PREFETCH: z.coerce.number().int().min(1).max(500).default(4),
  // PostgreSQL limits so a hung database fails fast instead of holding the pool forever.
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
  DB_IDLE_TX_TIMEOUT_MS: z.coerce.number().int().min(0).default(60_000),
  // Object storage: connect and socket idle limits.
  S3_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(3_000),
  S3_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).default(30_000),
  // Tests only: every bus retry waits 1 s instead of 5, 30, 120 s.
  RETRY_TEST_TIER: z.enum(["0", "1", "true", "false", "on", "off"]).default("0").transform((v) => v === "1" || v === "true" || v === "on"),
});

export interface Config extends z.infer<typeof EnvSchema> {
  /** RabbitMQ virtual host, read from the path of RABBITMQ_URL ("/" when empty). */
  RABBITMQ_VHOST: string;
  /** Redis database index, read from the path of REDIS_URL (0 when empty). */
  REDIS_DB: number;
  /** Management API base URL without credentials, and the Authorization header value for it. */
  MGMT_BASE_URL: string;
  MGMT_AUTH: string;
}

function vhostOf(amqpUrl: string): string {
  const path = new URL(amqpUrl).pathname.replace(/^\//, "");
  return path === "" ? "/" : decodeURIComponent(path);
}

function redisDbOf(redisUrl: string): number {
  const path = new URL(redisUrl).pathname.replace(/^\//, "");
  const n = Number(path === "" ? "0" : path);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Splits user and password out of the management URL (fetch refuses URLs with credentials). */
function mgmtOf(mgmtUrl: string | undefined, amqpUrl: string): { base: string; auth: string } {
  const url = new URL(mgmtUrl ?? `http://${new URL(amqpUrl).host.replace(/:\d+$/, "")}:15672`);
  const user = url.username !== "" ? decodeURIComponent(url.username) : decodeURIComponent(new URL(amqpUrl).username);
  const pass = url.password !== "" ? decodeURIComponent(url.password) : decodeURIComponent(new URL(amqpUrl).password);
  url.username = "";
  url.password = "";
  return { base: url.toString().replace(/\/$/, ""), auth: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` };
}

/** Reads and validates the environment. Throws a message that names the bad variables and never prints values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid configuration: ${names}`);
  }
  const c = parsed.data;
  const mgmt = mgmtOf(c.RABBITMQ_MGMT_URL, c.RABBITMQ_URL);
  return {
    ...c,
    RABBITMQ_VHOST: vhostOf(c.RABBITMQ_URL),
    REDIS_DB: redisDbOf(c.REDIS_URL),
    MGMT_BASE_URL: mgmt.base,
    MGMT_AUTH: mgmt.auth,
  };
}

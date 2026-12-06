// The runner's only reader of process.env. On the host the values come from
// `stack.mjs --slot <n> exec`; in the runner container from docker-compose.yml.
// Defaults are the compose network names, so a container needs no extra settings.
import { z } from "zod";

export const SERVICE_NAMES = ["registration", "payments", "allocation", "admitcard", "scanning", "scoring", "lookup", "notifications"] as const;
export const SIMULATOR_NAMES = ["gateway", "sms", "whatsapp", "hub", "department"] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];
export type SimulatorName = (typeof SIMULATOR_NAMES)[number];

const SERVICE_PORTS: Record<ServiceName, number> = {
  registration: 4001, payments: 4002, allocation: 4003, admitcard: 4004,
  scanning: 4005, scoring: 4006, lookup: 4007, notifications: 4008,
};
const SIMULATOR_PORTS: Record<SimulatorName, number> = { gateway: 4101, sms: 4102, whatsapp: 4103, hub: 4104, department: 4105 };

const url = (fallback: string) => z.string().url().default(fallback);

const schema = z.object({
  ...Object.fromEntries(SERVICE_NAMES.map((s) => [`${s.toUpperCase()}_URL`, url(`http://${s}:${SERVICE_PORTS[s]}`)])),
  ...Object.fromEntries(SIMULATOR_NAMES.map((s) => [`SIM_${s.toUpperCase()}_URL`, url(`http://sim-${s}:${SIMULATOR_PORTS[s]}`)])),
  JWT_SECRET: z.string().min(1).default("dev-only-jwt"),
  RABBITMQ_URL: z.string().optional(),
  RABBITMQ_MGMT_URL: z.string().url().optional(),
  S3_ENDPOINT: url("http://seaweedfs:8333"),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY: z.string().default("dev-only-s3-key"),
  S3_SECRET_KEY: z.string().default("dev-only-s3-secret"),
  S3_BUCKET_PREFIX: z.string().default(""),
  SLOT: z.coerce.number().int().min(1).max(9).optional(),
  DOCKER_SOCKET: z.string().optional(),
  COMPOSE_PROJECT: z.string().default("parikshahub"),
  RUNNER_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  QUIESCE_TIMEOUT_MS: z.coerce.number().int().positive().default(180000),
  // RabbitMQ management statistics refresh about every 5 s, so "empty" must hold that long.
  // Queues allowed to hold messages with no consumer (comma separated), for services not running in a stack.
  // Degraded mode only (PLAN B.4 rule 2): let S10 build the final draft by hand when the pipeline did not.
  RUNNER_ALLOW_MANUAL_FINAL: z.string().default("").transform((v) => v === "1" || v === "true"),
  QUIESCE_IDLE_QUEUES: z.string().default(""),
  // Routes of a later wave that are not built yet (comma separated, `service` or `service:/path`). A probe of such a
  // route that answers ROUTE_NOT_FOUND is noted instead of blocking the check; any other answer is judged as usual.
  RUNNER_PENDING_ROUTES: z.string().default(""),
  // The git commit of the code that runs, written into --report records (the container has no git).
  RUNNER_COMMIT: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
  QUIESCE_STABLE_MS: z.coerce.number().int().nonnegative().default(5500),
  // Centres post attendance with an X-Api-Key (seeded in compose); demo value by default.
  CENTRE_API_KEY: z.string().default("dev-only-centre-key"),
  // Staff demo logins (same JSON as registration's STAFF_USERS), printed by the demo seed.
  STAFF_USERS: z.string().optional(),
});

export interface RunnerConfig {
  services: Record<ServiceName, string>;
  simulators: Record<SimulatorName, string>;
  jwtSecret: string;
  rabbitUrl: string | undefined;
  rabbitMgmtUrl: string | undefined;
  s3: { endpoint: string; region: string; accessKey: string; secretKey: string; bucketPrefix: string };
  slot: number | undefined;
  dockerSocket: string;
  composeProject: string;
  httpTimeoutMs: number;
  quiesceTimeoutMs: number;
  quiesceStableMs: number;
  quiesceIdleQueues: string[];
  commit: string | null;
  pendingRoutes: string[];
  allowManualFinalDraft: boolean;
  centreApiKey: string;
  staffUsers: string | undefined;
}

export function loadRunnerConfig(env: Record<string, string | undefined> = process.env): RunnerConfig {
  const e = schema.parse(env) as Record<string, unknown> & z.infer<typeof schema>;
  const str = (key: string) => String(e[key]);
  return {
    services: Object.fromEntries(SERVICE_NAMES.map((s) => [s, str(`${s.toUpperCase()}_URL`)])) as Record<ServiceName, string>,
    simulators: Object.fromEntries(SIMULATOR_NAMES.map((s) => [s, str(`SIM_${s.toUpperCase()}_URL`)])) as Record<SimulatorName, string>,
    jwtSecret: e.JWT_SECRET,
    rabbitUrl: e.RABBITMQ_URL,
    rabbitMgmtUrl: e.RABBITMQ_MGMT_URL,
    s3: { endpoint: e.S3_ENDPOINT, region: e.S3_REGION, accessKey: e.S3_ACCESS_KEY, secretKey: e.S3_SECRET_KEY, bucketPrefix: e.S3_BUCKET_PREFIX },
    slot: e.SLOT,
    dockerSocket: e.DOCKER_SOCKET ?? (process.platform === "win32" ? "//./pipe/docker_engine" : "/var/run/docker.sock"),
    composeProject: e.COMPOSE_PROJECT,
    httpTimeoutMs: e.RUNNER_HTTP_TIMEOUT_MS,
    quiesceTimeoutMs: e.QUIESCE_TIMEOUT_MS,
    quiesceStableMs: e.QUIESCE_STABLE_MS,
    allowManualFinalDraft: e.RUNNER_ALLOW_MANUAL_FINAL,
    quiesceIdleQueues: e.QUIESCE_IDLE_QUEUES.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
    commit: e.RUNNER_COMMIT ?? null,
    pendingRoutes: e.RUNNER_PENDING_ROUTES.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
    centreApiKey: e.CENTRE_API_KEY,
    staffUsers: e.STAFF_USERS,
  };
}

import { z } from "zod";

// Settings of the payments service that are not part of the platform config.
const EnvSchema = z.object({
  EXAM_FEE_PAISE: z.coerce.number().int().positive().default(50_000),
  SIM_GATEWAY_URL: z.string().min(1).default("http://localhost:4101"),
  // Where the gateway posts its callbacks: this service's own address as the gateway can reach it.
  PAYMENTS_URL: z.string().min(1).default("http://localhost:4002"),
  GATEWAY_CALLBACK_SECRET: z.string().min(1).default("dev-only-gateway-secret"),
  GATEWAY_TIMEOUT_MS: z.coerce.number().int().min(100).default(3000),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(100).default(5000),
  RECONCILE_BASE_MINUTES: z.coerce.number().min(0.01).default(2),
  RECONCILE_MAX_MINUTES: z.coerce.number().min(0.01).default(60),
  NOT_FOUND_MIN_CHECKS: z.coerce.number().int().min(1).default(2),
});

export interface PaymentsConfig {
  examFeePaise: number;
  gatewayUrl: string;
  callbackUrl: string;
  callbackSecret: string;
  gatewayTimeoutMs: number;
  reconcileIntervalMs: number;
  reconcileBaseMs: number;
  reconcileMaxMs: number;
  notFoundMinChecks: number;
}

export function loadPaymentsConfig(env: NodeJS.ProcessEnv = process.env): PaymentsConfig {
  const e = EnvSchema.parse(env);
  return {
    examFeePaise: e.EXAM_FEE_PAISE,
    gatewayUrl: e.SIM_GATEWAY_URL.replace(/\/$/, ""),
    callbackUrl: `${e.PAYMENTS_URL.replace(/\/$/, "")}/gateway/callback`,
    callbackSecret: e.GATEWAY_CALLBACK_SECRET,
    gatewayTimeoutMs: e.GATEWAY_TIMEOUT_MS,
    reconcileIntervalMs: e.RECONCILE_INTERVAL_MS,
    reconcileBaseMs: Math.round(e.RECONCILE_BASE_MINUTES * 60_000),
    reconcileMaxMs: Math.round(e.RECONCILE_MAX_MINUTES * 60_000),
    notFoundMinChecks: e.NOT_FOUND_MIN_CHECKS,
  };
}

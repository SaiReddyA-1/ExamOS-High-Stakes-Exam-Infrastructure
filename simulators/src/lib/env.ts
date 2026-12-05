import { z } from "zod";

// Simulator settings that are not part of the platform config. Read in one place.
const SimEnvSchema = z.object({
  GATEWAY_CALLBACK_SECRET: z.string().min(1).default("dev-only-gateway-secret"),
});

export type SimEnv = z.infer<typeof SimEnvSchema>;

export function loadSimEnv(env: NodeJS.ProcessEnv = process.env): SimEnv {
  return SimEnvSchema.parse(env);
}

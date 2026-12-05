import { z } from "zod";
import { defineEvent } from "../registry.js";

export const OpsAlertSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string(),
  context: z.record(z.string(), z.unknown()),
});
export type OpsAlert = z.infer<typeof OpsAlertSchema>;

defineEvent("ops.alert", 1, OpsAlertSchema);

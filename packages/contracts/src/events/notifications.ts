import { z } from "zod";
import { defineEvent } from "../registry.js";
import { CandidateIdSchema } from "./common.js";

export const NotificationDeliveredSchema = z.object({
  notificationId: z.string().min(1),
  candidateId: CandidateIdSchema,
  kind: z.string().min(1),
  channel: z.enum(["sms", "whatsapp"]),
});
export type NotificationDelivered = z.infer<typeof NotificationDeliveredSchema>;

defineEvent("notification.delivered", 1, NotificationDeliveredSchema);

import { z } from "zod";
import { CandidateIdSchema, IsoSchema } from "../events/common.js";
import { SelectionChangedSchema } from "../events/scoring.js";

// POST /vendors/sms/receipts and /vendors/whatsapp/receipts (signed by a shared key header)
export const VendorReceiptSchema = z.object({
  clientRef: z.string().min(1),
  status: z.enum(["delivered", "failed"]),
  at: IsoSchema,
});
export type VendorReceipt = z.infer<typeof VendorReceiptSchema>;

export const NotificationKindSchema = z.enum(["result", "result_corrected", "admit_card_reissued"]);
export const DeliveryStatusSchema = z.enum(["queued", "sending", "accepted", "delivered", "unconfirmed", "failed"]);
export const NotificationViewSchema = z.object({
  notificationId: z.string(),
  kind: NotificationKindSchema,
  deliveries: z.array(z.object({ channel: z.enum(["sms", "whatsapp"]), status: DeliveryStatusSchema })),
});
export const MyNotificationsResponseSchema = z.object({ items: z.array(NotificationViewSchema) });
export const NotificationsSummarySchema = z.object({
  notifications: z.number().int().nonnegative(),
  deliveries: z.record(DeliveryStatusSchema, z.number().int().nonnegative()),
});
export const UnreachedResponseSchema = z.object({
  items: z.array(z.object({ candidateId: CandidateIdSchema, kind: NotificationKindSchema })),
});

// PUT /admin/departments
export const PutDepartmentsRequestSchema = z.object({
  departments: z.array(z.object({ departmentId: z.string().min(1), webhookUrl: z.url(), secret: z.string().min(1) })),
});
export const WebhookDeliveryViewSchema = z.object({
  deliveryId: z.string(),
  departmentId: z.string(),
  seq: z.number().int().positive(),
  status: z.enum(["pending", "delivered", "parked"]),
  attempts: z.number().int().nonnegative(),
});
export const WebhookDeliveriesResponseSchema = z.object({ items: z.array(WebhookDeliveryViewSchema) });

// Department webhook: POST <webhookUrl>, headers X-PH-Delivery-Id, X-PH-Seq,
// X-PH-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>.
export const WebhookBodySchema = z.object({
  deliveryId: z.string().min(1),
  departmentId: z.string().min(1),
  seq: z.number().int().positive(),
  type: z.literal("selection.changed"),
  data: SelectionChangedSchema,
});
export type WebhookBody = z.infer<typeof WebhookBodySchema>;
/** The department rejects a timestamp more than 5 minutes from its clock. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

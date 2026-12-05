import { z } from "zod";
import { IsoSchema } from "../events/common.js";

// B5: attempt and order shapes
export const OrderStatusSchema = z.enum(["created", "pending", "paid", "waived"]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;
export const AttemptStatusSchema = z.enum(["pending", "succeeded", "failed", "surplus"]);
export type AttemptStatus = z.infer<typeof AttemptStatusSchema>;
export const OrderPurposeSchema = z.enum(["exam_fee", "objection_fee"]);

export const AttemptViewSchema = z.object({
  attemptId: z.string().min(1),
  status: AttemptStatusSchema,
  createdAt: IsoSchema,
});
export type AttemptView = z.infer<typeof AttemptViewSchema>;

// GET /orders/:orderId
export const OrderViewSchema = z.object({
  orderId: z.string().min(1),
  purpose: OrderPurposeSchema,
  amountPaise: z.number().int().nonnegative(),
  status: OrderStatusSchema,
  attempts: z.array(AttemptViewSchema),
});
export type OrderView = z.infer<typeof OrderViewSchema>;
// GET /me/orders
export const MyOrdersResponseSchema = z.object({ orders: z.array(OrderViewSchema) });

// POST /orders/:orderId/pay. `failed` means this attempt was declined and the order can be paid again.
export const PayResponseSchema = z.object({
  status: z.enum(["paid", "pending", "failed"]),
  attemptId: z.string().min(1),
});
export type PayResponse = z.infer<typeof PayResponseSchema>;

// POST /gateway/callback (signed with X-Gateway-Signature, no JWT). The body carries attemptRef and orderRef.
export const GatewayCallbackSchema = z.object({
  eventId: z.string().min(1),
  attemptRef: z.string().min(1),
  orderRef: z.string().min(1),
  status: z.enum(["succeeded", "failed"]),
  amountPaise: z.number().int().nonnegative(),
  gatewayTxnId: z.string().min(1).nullable(),
});
export type GatewayCallback = z.infer<typeof GatewayCallbackSchema>;

// GET /admin/discrepancies
export const DiscrepancyViewSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  attemptId: z.string().min(1).nullable(),
  seen: z.enum(["callback", "status_query"]),
  claimedStatus: z.string(),
  at: IsoSchema,
  resolved: z.boolean(),
});
export const DiscrepanciesResponseSchema = z.object({ items: z.array(DiscrepancyViewSchema) });

// GET /admin/summary (the runner compares this with the gateway ledger, INV1)
export const PaymentsSummarySchema = z.object({
  orders: z.record(OrderStatusSchema, z.number().int().nonnegative()),
  attempts: z.record(AttemptStatusSchema, z.number().int().nonnegative()),
  charges: z.object({ count: z.number().int().nonnegative(), amountPaise: z.number().int().nonnegative() }),
  refunds: z.object({ count: z.number().int().nonnegative(), amountPaise: z.number().int().nonnegative() }),
});
export type PaymentsSummary = z.infer<typeof PaymentsSummarySchema>;

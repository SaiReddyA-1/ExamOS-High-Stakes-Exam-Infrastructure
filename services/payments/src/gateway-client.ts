import { z } from "zod";
import { currentTraceId } from "@ph/platform";

const PaymentViewSchema = z.object({
  attemptRef: z.string(),
  orderRef: z.string(),
  status: z.enum(["succeeded", "failed", "pending"]),
  amountPaise: z.number().int(),
  gatewayTxnId: z.string().nullable(),
});
export type PaymentView = z.infer<typeof PaymentViewSchema>;

const RefundViewSchema = z.object({ refundRef: z.string(), gatewayRefundId: z.string(), status: z.literal("completed"), amountPaise: z.number().int() });
export type RefundView = z.infer<typeof RefundViewSchema>;

/** Outcome of a call to the gateway. `unknown` covers timeouts, network errors and 5xx: the payment may or may not have happened. */
export type GatewayResult<T> = { kind: "ok"; value: T } | { kind: "not_found" } | { kind: "rejected"; status: number } | { kind: "unknown" };

export interface GatewayClient {
  charge(input: { attemptRef: string; orderRef: string; amountPaise: number; callbackUrl: string }): Promise<GatewayResult<PaymentView>>;
  status(attemptRef: string): Promise<GatewayResult<PaymentView>>;
  refund(input: { refundRef: string; attemptRef: string; amountPaise: number }): Promise<GatewayResult<RefundView>>;
}

async function call<T>(url: string, init: RequestInit, timeoutMs: number, schema: z.ZodType<T>): Promise<GatewayResult<T>> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "content-type": "application/json", "x-trace-id": currentTraceId() },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) return { kind: "not_found" };
    if (res.status >= 500 || res.status === 429) return { kind: "unknown" };
    if (!res.ok) return { kind: "rejected", status: res.status };
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "unknown" };
  } catch {
    // Timeout or connection error: the outcome is unknown, never "failed".
    return { kind: "unknown" };
  }
}

export function createGatewayClient(baseUrl: string, timeoutMs: number): GatewayClient {
  return {
    charge: (input) => call(`${baseUrl}/gateway/payments`, { method: "POST", body: JSON.stringify(input) }, timeoutMs, PaymentViewSchema),
    status: (attemptRef) => call(`${baseUrl}/gateway/payments/${encodeURIComponent(attemptRef)}`, { method: "GET" }, timeoutMs, PaymentViewSchema),
    refund: (input) => call(`${baseUrl}/gateway/refunds`, { method: "POST", body: JSON.stringify(input) }, timeoutMs, RefundViewSchema),
  };
}

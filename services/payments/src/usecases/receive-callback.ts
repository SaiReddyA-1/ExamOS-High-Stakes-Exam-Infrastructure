import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { paymentsApi } from "@ph/contracts";
import { badRequest, clock, emit } from "@ph/platform";
import { callbacks, discrepancies, orders, paymentAttempts } from "../db/schema.js";
import type { Evidence } from "../domain/confirm.js";
import { confirmAttemptIn } from "./confirm-attempt.js";

type GatewayCallback = paymentsApi.GatewayCallback;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rejectMismatch(db: NodePgDatabase, cb: GatewayCallback, orderId: string, detail: string): Promise<never> {
  await db.transaction(async (tx) => {
    await tx.insert(discrepancies).values({
      id: randomUUID(), orderId, attemptId: cb.attemptRef, seen: "callback", claimedStatus: cb.status, detail, at: clock.now(),
    });
    await emit(tx, "ops.alert", 1, orderId, {
      code: "PAYMENT_CALLBACK_MISMATCH", severity: "warning", message: detail, context: { orderId, attemptId: cb.attemptRef },
    });
  });
  throw badRequest("CALLBACK_MISMATCH", detail);
}

/**
 * A signed callback. It must name an attempt we created, with the order and amount we stored. The callback id is the
 * dedupe key: a second copy is recorded as already seen and changes nothing. The row and the confirm commit together.
 */
export async function receiveCallback(db: NodePgDatabase, cb: GatewayCallback): Promise<{ duplicate: boolean }> {
  if (!UUID.test(cb.attemptRef)) throw badRequest("UNKNOWN_ATTEMPT", "attemptRef is not known");
  const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.attemptId, cb.attemptRef));
  if (!attempt) throw badRequest("UNKNOWN_ATTEMPT", "attemptRef is not known");
  const [order] = await db.select().from(orders).where(eq(orders.orderId, attempt.orderId));
  if (!order) throw badRequest("UNKNOWN_ATTEMPT", "attemptRef is not known");
  if (cb.orderRef !== order.orderId) return rejectMismatch(db, cb, order.orderId, "callback names a different order than the attempt");
  if (cb.amountPaise !== attempt.amountPaise) return rejectMismatch(db, cb, order.orderId, "callback amount differs from the attempt amount");
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(callbacks)
      .values({ callbackId: cb.eventId, orderId: order.orderId, attemptId: attempt.attemptId, payload: cb })
      .onConflictDoNothing()
      .returning({ callbackId: callbacks.callbackId });
    if (inserted.length === 0) return { duplicate: true };
    const evidence: Evidence = {
      source: "callback", outcome: cb.status, amountPaise: cb.amountPaise, orderRef: cb.orderRef, gatewayTxnId: cb.gatewayTxnId,
    };
    await confirmAttemptIn(tx, attempt.attemptId, evidence);
    return { duplicate: false };
  });
}

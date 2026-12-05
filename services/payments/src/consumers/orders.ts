import { randomUUID } from "node:crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { ApplicationSubmittedSchema, ObjectionCreatedSchema, type Envelope } from "@ph/contracts";
import { clock, emit, handleOnce, logger, PermanentError } from "@ph/platform";
import { ledger, orders } from "../db/schema.js";

/**
 * application.submitted creates the exam fee order (unique per candidate). A waived applicant gets a waived order,
 * a waiver ledger entry and fee.paid at once, with no gateway call. A second delivery finds the order and does nothing.
 */
export async function onApplicationSubmitted(db: NodePgDatabase, env: Envelope, examFeePaise: number): Promise<void> {
  const parsed = ApplicationSubmittedSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError("application.submitted payload is not valid");
  const { candidateId, feeCategory } = parsed.data;
  await handleOnce(db, "payments.application-submitted", env, async (tx) => {
    const waived = feeCategory === "waived";
    const [order] = await tx
      .insert(orders)
      .values({
        orderId: randomUUID(), purpose: "exam_fee", ref: candidateId, candidateId,
        amountPaise: waived ? 0 : examFeePaise, status: waived ? "waived" : "created", paidAt: waived ? clock.now() : null,
      })
      .onConflictDoNothing()
      .returning();
    if (!order || !waived) return;
    await tx.insert(ledger).values({ orderId: order.orderId, kind: "waiver", amountPaise: 0, source: "system" });
    await emit(tx, "fee.paid", 1, candidateId, {
      candidateId, orderId: order.orderId, attemptId: null, amountPaise: 0, method: "waiver", gatewayTxnId: null,
    });
  });
}

/** objection.created creates the objection fee order, one per objection. */
export async function onObjectionCreated(db: NodePgDatabase, env: Envelope): Promise<void> {
  const parsed = ObjectionCreatedSchema.safeParse(env.payload);
  if (!parsed.success) throw new PermanentError("objection.created payload is not valid");
  const { objectionId, candidateId, amountPaise } = parsed.data;
  await handleOnce(db, "payments.objection-created", env, async (tx) => {
    await tx
      .insert(orders)
      .values({ orderId: randomUUID(), purpose: "objection_fee", ref: objectionId, candidateId, amountPaise, status: "created" })
      .onConflictDoNothing();
  });
}

/** objection.resolved belongs to the refund work of a later package (P2-D); it is acknowledged here and ignored. */
export async function onObjectionResolved(db: NodePgDatabase, env: Envelope): Promise<void> {
  await handleOnce(db, "payments.objection-resolved", env, async () => {
    logger.info({ eventId: env.id }, "objection.resolved ignored until refunds are built");
  });
}

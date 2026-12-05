import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  advanceClock, applyAndGetOrder, controllerToken, gatewayFaults, gatewayLedger, getOrder, http, pay, postCallback, resetAll, settledCharges,
  signedCallback, summary, urls, waitFor,
} from "./helpers.js";

beforeEach(async () => {
  await resetAll();
});

async function pendingAttempt(): Promise<{ token: string; orderId: string; attemptId: string }> {
  const { token, orderId } = await applyAndGetOrder();
  await gatewayFaults({ down: true });
  const first = await pay(token, orderId);
  await gatewayFaults({});
  return { token, orderId, attemptId: first.body.attemptId as string };
}

const callbackBody = (attemptId: string, orderId: string, extra: Record<string, unknown> = {}) => ({
  eventId: `evt_${randomUUID()}`, attemptRef: attemptId, orderRef: orderId, status: "succeeded", amountPaise: 50_000, gatewayTxnId: `gtx_${randomUUID()}`, ...extra,
});

describe("gateway callback", () => {
  it("is rejected without a valid signature", async () => {
    const { orderId, attemptId } = await pendingAttempt();
    const { raw, signature } = signedCallback(callbackBody(attemptId, orderId));
    expect((await postCallback(raw, undefined)).status).toBe(401);
    expect((await postCallback(raw, "00".repeat(32))).status).toBe(401);
    expect((await postCallback(raw, signature.slice(0, 10))).status).toBe(401);
    const other = signedCallback(callbackBody(attemptId, orderId), "some-other-secret");
    expect((await postCallback(other.raw, other.signature)).status).toBe(401);
    expect((await summary()).orders.paid).toBe(0);
  });

  it("is rejected with 400 when attempt, order or amount do not match, and leaves a discrepancy", async () => {
    const { orderId, attemptId } = await pendingAttempt();
    const wrongAmount = signedCallback(callbackBody(attemptId, orderId, { amountPaise: 49_999 }));
    expect((await postCallback(wrongAmount.raw, wrongAmount.signature)).status).toBe(400);
    const wrongOrder = signedCallback(callbackBody(attemptId, randomUUID()));
    expect((await postCallback(wrongOrder.raw, wrongOrder.signature)).status).toBe(400);
    const unknown = signedCallback(callbackBody(randomUUID(), orderId));
    expect((await postCallback(unknown.raw, unknown.signature)).status).toBe(400);
    const notAnId = signedCallback(callbackBody("not-a-uuid", orderId));
    expect((await postCallback(notAnId.raw, notAnId.signature)).status).toBe(400);
    expect((await summary()).orders.paid).toBe(0);
    const d = await http("GET", `${urls.payments}/admin/discrepancies`, { token: controllerToken() });
    expect(d.body.items.length).toBeGreaterThanOrEqual(2);
  });

  it("the same callback twice confirms once; the second is recorded as a duplicate", async () => {
    const { token, orderId, attemptId } = await pendingAttempt();
    const { raw, signature } = signedCallback(callbackBody(attemptId, orderId, { eventId: "evt_fixed_1" }));
    const first = await postCallback(raw, signature);
    const second = await postCallback(raw, signature);
    expect(first.body).toEqual({ received: true, duplicate: false });
    expect(second.body).toEqual({ received: true, duplicate: true });
    expect((await getOrder(token, orderId)).body.status).toBe("paid");
    const s = await summary();
    expect(s.attempts.succeeded).toBe(1);
    expect(s.duplicateFeePaid).toEqual([]);
  });

  it("a failure callback does not fail the attempt; the status query decides", async () => {
    const { token, orderId, attemptId } = await pendingAttempt();
    const { raw, signature } = signedCallback(callbackBody(attemptId, orderId, { status: "failed", gatewayTxnId: null }));
    expect((await postCallback(raw, signature)).status).toBe(200);
    const order = (await getOrder(token, orderId)).body;
    expect(order.attempts[0].status).toBe("pending");
  });
});

describe("a lost attempt and a late success", () => {
  it("not found twice marks the first attempt failed; a late success for it after a second attempt paid is refunded once", async () => {
    const { token, orderId, attemptId } = await pendingAttempt();
    // The gateway never heard of the first attempt. Two checks apart, and old enough in real time, mark it failed.
    await advanceClock(10 * 60_000);
    await new Promise((r) => setTimeout(r, 7000));
    await advanceClock(30 * 60_000);
    await waitFor(async () => (await getOrder(token, orderId)).body.status === "created", 60_000);
    const second = await pay(token, orderId);
    expect(second.body.status).toBe("paid");
    expect(second.body.attemptId).not.toBe(attemptId);
    // Now the first request "arrives late" at the gateway: a second real charge for the same order.
    await gatewayFaults({ callbackCopies: 1 });
    const late = await http("POST", `${urls.gateway}/gateway/payments`, {
      body: { attemptRef: attemptId, orderRef: orderId, amountPaise: 50_000, callbackUrl: `${urls.payments}/gateway/callback` },
    });
    expect(late.status).toBe(200);
    await waitFor(async () => (await summary()).attempts.surplus === 1, 60_000);
    await waitFor(async () => (await summary()).refunds.count === 1, 60_000);
    const ledger = await gatewayLedger();
    expect(ledger.filter((i) => i.kind === "charge" && i.status === "succeeded")).toHaveLength(2);
    expect(ledger.filter((i) => i.kind === "refund")).toHaveLength(1);
    expect(settledCharges(ledger)).toHaveLength(1);
    const s = await summary();
    expect(s.duplicateFeePaid).toEqual([]);
    expect(s.orders.paid).toBe(1);
    const d = await http("GET", `${urls.payments}/admin/discrepancies`, { token: controllerToken() });
    expect(d.body.items.length).toBeGreaterThanOrEqual(1);
  });
});

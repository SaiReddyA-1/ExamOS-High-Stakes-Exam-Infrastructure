import { beforeEach, describe, expect, it } from "vitest";
import {
  advanceClock, applyAndGetOrder, candidateToken, controllerToken, gatewayFaults, gatewayLedger, getOrder, http, pay, resetAll, settledCharges,
  summary, urls, waitFor,
} from "./helpers.js";

async function eventsOfTrace(base: string, traceId: string, type: string): Promise<number> {
  const trace = await http("GET", `${base}/ops/trace/${traceId}`, { token: controllerToken() });
  return (trace.body.outbox as { type: string }[]).filter((e) => e.type === type).length;
}

beforeEach(async () => {
  await resetAll();
});

describe("scenario 1: pay once despite gateway faults", () => {
  it("timeout, two callbacks, one an hour late: one charge, one fee.paid, application confirmed once", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await gatewayFaults({ timeoutNext: 1, callbackCopies: 2, callbackDelaysMs: [0, 3_600_000] });
    const traceId = "scenario-1-trace-0001";
    const first = await http("POST", `${urls.payments}/orders/${orderId}/pay`, { token, headers: { "x-trace-id": traceId } });
    expect(first.body.status).toBe("pending");
    // The first callback copy arrives at once and confirms through the callback path.
    await waitFor(async () => (await getOrder(token, orderId)).body.status === "paid");
    // The second copy is due only an hour later on the injectable clock.
    await advanceClock(3_600_000 + 1000);
    await waitFor(async () => (await summary()).orders.paid === 1);
    await new Promise((r) => setTimeout(r, 1500));
    const s = await summary();
    expect(s.orders.paid).toBe(1);
    expect(s.attempts.succeeded).toBe(1);
    expect(s.charges.count).toBe(1);
    expect(s.duplicateFeePaid).toEqual([]);
    const ledger = await gatewayLedger();
    expect(ledger.filter((i) => i.kind === "charge")).toHaveLength(1);
    expect(settledCharges(ledger)).toHaveLength(1);
    expect(await eventsOfTrace(urls.payments, traceId, "fee.paid")).toBe(1);
    await waitFor(async () => (await eventsOfTrace(urls.registration, traceId, "application.confirmed")) === 1);
    const app = await http("GET", `${urls.registration}/me/application`, { token });
    expect(app.body.status).toBe("confirmed");
  });

  it("with no callback at all the reconciler settles the timed out payment after the clock moves on", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await gatewayFaults({ timeoutNext: 1, callbackCopies: 0 });
    const first = await pay(token, orderId);
    expect(first.body.status).toBe("pending");
    expect((await getOrder(token, orderId)).body.status).toBe("pending");
    await advanceClock(3_600_000);
    await waitFor(async () => (await getOrder(token, orderId)).body.status === "paid");
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
    expect((await summary()).charges.count).toBe(1);
  });

  it("a timeout never allows a second attempt: the next pay reuses the pending attempt", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await gatewayFaults({ timeoutNext: 1, callbackCopies: 0 });
    const first = await pay(token, orderId);
    expect(first.body.status).toBe("pending");
    const second = await pay(token, orderId);
    expect(second.body.attemptId).toBe(first.body.attemptId);
    const order = (await getOrder(token, orderId)).body;
    expect(order.attempts).toHaveLength(1);
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
  });

  it("gateway down: pay stays pending on the same attempt and money is never charged twice afterwards", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await gatewayFaults({ down: true });
    const first = await pay(token, orderId);
    const second = await pay(token, orderId);
    expect([first.body.status, second.body.status]).toEqual(["pending", "pending"]);
    expect(second.body.attemptId).toBe(first.body.attemptId);
    await gatewayFaults({});
    const third = await pay(token, orderId);
    expect(third.body.status).toBe("paid");
    expect(third.body.attemptId).toBe(first.body.attemptId);
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
  });
});

describe("payment rules", () => {
  it("50 concurrent pays on one order give one attempt and one gateway charge", async () => {
    const { token, orderId } = await applyAndGetOrder();
    const replies = await Promise.all(Array.from({ length: 50 }, () => pay(token, orderId)));
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect(new Set(replies.map((r) => r.body.attemptId)).size).toBe(1);
    expect(replies.every((r) => r.body.status === "paid")).toBe(true);
    expect((await getOrder(token, orderId)).body.attempts).toHaveLength(1);
    expect(await gatewayLedger()).toHaveLength(1);
    expect((await summary()).duplicateFeePaid).toEqual([]);
  });

  it("declined, retried, paid gives two attempts and one settled charge", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await gatewayFaults({ declineNext: 1 });
    const declined = await pay(token, orderId);
    expect(declined.body.status).toBe("failed");
    expect((await getOrder(token, orderId)).body.status).toBe("created");
    const retried = await pay(token, orderId);
    expect(retried.body.status).toBe("paid");
    expect(retried.body.attemptId).not.toBe(declined.body.attemptId);
    const order = (await getOrder(token, orderId)).body;
    expect(order.attempts.map((a: { status: string }) => a.status)).toEqual(["failed", "succeeded"]);
    const ledger = await gatewayLedger();
    expect(ledger.map((i) => i.status)).toEqual(["failed", "succeeded"]);
    expect(settledCharges(ledger)).toHaveLength(1);
    expect((await summary()).charges.count).toBe(1);
  });

  it("paying a paid order calls the gateway nothing more", async () => {
    const { token, orderId } = await applyAndGetOrder();
    expect((await pay(token, orderId)).body.status).toBe("paid");
    const again = await pay(token, orderId);
    expect(again.body.status).toBe("paid");
    expect(await gatewayLedger()).toHaveLength(1);
  });

  it("a candidate gets 404 for another candidate's order, to read and to pay", async () => {
    const a = await applyAndGetOrder();
    const b = await applyAndGetOrder();
    expect((await getOrder(a.token, b.orderId)).status).toBe(404);
    expect((await pay(a.token, b.orderId)).status).toBe(404);
    expect((await pay(candidateToken(b.candidateId), b.orderId)).status).toBe(200);
  });

  it("a waived applicant gets a waived order and fee.paid with no gateway call", async () => {
    const { token, orderId } = await applyAndGetOrder({ feeCategory: "waived" });
    const order = (await getOrder(token, orderId)).body;
    expect(order.status).toBe("waived");
    expect(order.amountPaise).toBe(0);
    expect((await pay(token, orderId)).status).toBe(409);
    await waitFor(async () => (await http("GET", `${urls.registration}/me/application`, { token })).body.status === "confirmed");
    expect(await gatewayLedger()).toHaveLength(0);
  });
});

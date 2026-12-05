import { beforeEach, describe, expect, it } from "vitest";
import {
  advanceClock, applyAndGetOrder, controllerToken, getOrder, gatewayLedger, http, pay, resetAll, restartPayments, settledCharges, summary, urls, waitFor,
} from "./helpers.js";

const setCrash = (name: string) =>
  http("PUT", `${urls.payments}/control/faults`, { token: controllerToken(), body: { crashPoint: name, service: "payments" } });

beforeEach(async () => {
  await resetAll();
});

describe("crash points around the gateway call", () => {
  it("dies before the gateway call: nothing was charged, the lost attempt is failed by two not-found checks, the next pay charges once", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await setCrash("payments.before_gateway_call");
    await expect(pay(token, orderId)).rejects.toThrow();
    expect(await gatewayLedger()).toHaveLength(0);
    await restartPayments();
    const order = (await getOrder(token, orderId)).body;
    expect(order.status).toBe("pending");
    expect(order.attempts).toHaveLength(1);
    // Two checks, each at a due time that only the clock can reach.
    await advanceClock(10 * 60_000);
    await new Promise((r) => setTimeout(r, 8000));
    await advanceClock(20 * 60_000);
    await waitFor(async () => (await getOrder(token, orderId)).body.status === "created", 60_000);
    const retried = await pay(token, orderId);
    expect(retried.body.status).toBe("paid");
    expect((await getOrder(token, orderId)).body.attempts).toHaveLength(2);
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
    const s = await summary();
    expect(s.charges.count).toBe(1);
    expect(s.duplicateFeePaid).toEqual([]);
  });

  it("dies after the gateway call: the charge exists once, and after the restart the order is paid once with one fee.paid", async () => {
    const { token, orderId } = await applyAndGetOrder();
    await setCrash("payments.after_gateway_call");
    await expect(pay(token, orderId)).rejects.toThrow();
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
    await restartPayments();
    await advanceClock(10 * 60_000);
    await waitFor(async () => (await getOrder(token, orderId)).body.status === "paid", 60_000);
    await new Promise((r) => setTimeout(r, 1500));
    expect(settledCharges(await gatewayLedger())).toHaveLength(1);
    const s = await summary();
    expect(s.attempts.succeeded).toBe(1);
    expect(s.charges.count).toBe(1);
    expect(s.duplicateFeePaid).toEqual([]);
    expect((await pay(token, orderId)).body.status).toBe("paid");
    expect(await gatewayLedger()).toHaveLength(1);
  });
});

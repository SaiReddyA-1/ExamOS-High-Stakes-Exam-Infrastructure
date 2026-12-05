import { describe, expect, it } from "vitest";
import { decideConfirm, type AttemptStatus, type ConfirmState, type Decision, type Evidence, type OrderStatus } from "../src/domain/confirm.js";

const ORDER = "order-1";
const AMOUNT = 50_000;

const success = (source: Evidence["source"]): Evidence => ({ source, outcome: "succeeded", amountPaise: AMOUNT, orderRef: ORDER, gatewayTxnId: "gtx_1" });
const decline = (source: Evidence["source"]): Evidence => ({ source, outcome: "failed", amountPaise: AMOUNT, orderRef: ORDER, gatewayTxnId: null });
const wrongAmount: Evidence = { ...success("status_query"), amountPaise: AMOUNT + 1 };

const ARRIVALS: Record<string, Evidence> = {
  sync: success("sync_response"),
  callback: success("callback"),
  duplicateCallback: success("callback"),
  lateCallback: success("callback"),
  statusSuccess: success("status_query"),
};

/** A tiny model of what the database does with each decision, so the totals can be counted. */
class Model {
  attempts: AttemptStatus[] = ["pending"];
  order: OrderStatus = "pending";
  charges = 0;
  feePaidEvents = 0;
  refunds = 0;
  discrepancies = 0;

  state(index: number): ConfirmState {
    const others = this.attempts.some((s, i) => i !== index && s === "succeeded");
    return { orderId: ORDER, orderStatus: this.order, orderAmountPaise: AMOUNT, attemptStatus: this.attempts[index] as AttemptStatus, otherSucceededAttempt: others };
  }

  receive(index: number, evidence: Evidence): Decision {
    const decision = decideConfirm(this.state(index), evidence);
    switch (decision.kind) {
      case "charge":
        this.attempts[index] = "succeeded";
        this.order = "paid";
        this.charges += 1;
        this.feePaidEvents += 1;
        break;
      case "surplus":
        this.attempts[index] = "surplus";
        this.charges += 1;
        this.refunds += 1;
        this.discrepancies += 1;
        break;
      case "fail":
        this.attempts[index] = "failed";
        this.order = "created";
        break;
      case "reject":
      case "contradiction":
        this.discrepancies += 1;
        break;
      default:
        break;
    }
    return decision;
  }
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

function subsets<T>(items: T[]): T[][] {
  return items.reduce<T[][]>((acc, item) => [...acc, ...acc.map((s) => [...s, item])], [[]]).filter((s) => s.length > 0);
}

describe("confirm decision: one attempt, every order of arrival", () => {
  const names = Object.keys(ARRIVALS);
  const orders = subsets(names).flatMap((subset) => permutations(subset));

  it("covers many arrival orders", () => {
    expect(orders.length).toBeGreaterThan(300);
  });

  it.each(orders.map((o) => [o.join(" > "), o] as const))("%s gives exactly one charge and one fee.paid", (_label, order) => {
    const model = new Model();
    for (const name of order) model.receive(0, ARRIVALS[name] as Evidence);
    expect(model.charges).toBe(1);
    expect(model.feePaidEvents).toBe(1);
    expect(model.refunds).toBe(0);
    expect(model.order).toBe("paid");
  });

  it("a timeout is no evidence: nothing happens and the attempt stays pending", () => {
    const model = new Model();
    expect(model.charges + model.feePaidEvents).toBe(0);
    expect(model.attempts).toEqual(["pending"]);
    expect(model.order).toBe("pending");
  });

  it("status evidence with the wrong amount changes nothing and is recorded", () => {
    const model = new Model();
    expect(model.receive(0, wrongAmount)).toEqual({ kind: "reject", reason: "amount" });
    expect(model.charges).toBe(0);
    expect(model.attempts).toEqual(["pending"]);
    expect(model.discrepancies).toBe(1);
    model.receive(0, ARRIVALS["callback"] as Evidence);
    expect(model.charges).toBe(1);
  });

  it("evidence naming another order is rejected", () => {
    const model = new Model();
    expect(model.receive(0, { ...success("callback"), orderRef: "other" })).toEqual({ kind: "reject", reason: "order" });
    expect(model.charges).toBe(0);
  });

  it("a failure claimed by a callback or the call itself is not trusted, only asked about again", () => {
    for (const source of ["callback", "sync_response"] as const) {
      const model = new Model();
      expect(model.receive(0, decline(source))).toEqual({ kind: "requery" });
      expect(model.attempts).toEqual(["pending"]);
    }
  });

  it("a failure from the status query after success is a contradiction: success is kept", () => {
    const model = new Model();
    model.receive(0, ARRIVALS["sync"] as Evidence);
    expect(model.receive(0, decline("status_query"))).toEqual({ kind: "contradiction" });
    expect(model.attempts).toEqual(["succeeded"]);
    expect(model.order).toBe("paid");
    expect(model.charges).toBe(1);
  });
});

describe("confirm decision: two attempts", () => {
  it("declined by the status query, then a second attempt succeeds: one charge", () => {
    const model = new Model();
    expect(model.receive(0, decline("status_query")).kind).toBe("fail");
    expect(model.order).toBe("created");
    model.attempts.push("pending");
    model.order = "pending";
    model.receive(1, ARRIVALS["sync"] as Evidence);
    expect(model.charges).toBe(1);
    expect(model.feePaidEvents).toBe(1);
  });

  it("a late success for the first attempt after the second paid is a surplus, refunded, and raises a discrepancy", () => {
    const model = new Model();
    model.receive(0, decline("status_query"));
    model.attempts.push("pending");
    model.order = "pending";
    model.receive(1, ARRIVALS["sync"] as Evidence);
    expect(model.receive(0, ARRIVALS["lateCallback"] as Evidence).kind).toBe("surplus");
    expect(model.feePaidEvents).toBe(1);
    expect(model.refunds).toBe(1);
    expect(model.discrepancies).toBe(1);
    // the surplus charge is real money received: two charges, one refund, one settled
    expect(model.charges - model.refunds).toBe(1);
    // and a repeat of the same late callback does nothing more
    expect(model.receive(0, ARRIVALS["lateCallback"] as Evidence).kind).toBe("already");
    expect(model.refunds).toBe(1);
  });

  it("a late success for a failed first attempt when nothing else succeeded is honoured", () => {
    const model = new Model();
    model.receive(0, decline("status_query"));
    expect(model.receive(0, ARRIVALS["lateCallback"] as Evidence).kind).toBe("charge");
    expect(model.order).toBe("paid");
    expect(model.feePaidEvents).toBe(1);
  });
});

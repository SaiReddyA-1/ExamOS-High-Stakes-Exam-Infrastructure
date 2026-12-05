// Scenario 1: an applicant pays, the gateway times out, then sends the success callback
// twice, one of them an hour late. Around the named applicant, background payers meet the
// other gateway faults: a definite decline then a second attempt, more timeouts, and
// duplicate callbacks. Every order must end paid with exactly one settled charge in the
// gateway's own ledger, and every application confirmed once.
import type { Scenario } from "../scenario.js";
import { gatewayLedger } from "../invariants/ledgers.js";
import { probeCandidate } from "../world.js";
import { finish } from "./lib/finish.js";
import { examOrder, gatewayFaults, orderOf, payAs, registerApplicants, waitConfirmed, waitPaid } from "./lib/flows.js";
import type { Order, Registered } from "./lib/flows.js";
import { pool } from "./lib/util.js";

const HOUR_MS = 3_600_000;
const BACKGROUND: Record<string, number> = { small: 200, medium: 1000, full: 5000 };
const DECLINED = 5;
const TIMEOUTS = 10;

export const s01: Scenario = {
  id: 1,
  title: "Pay once despite gateway faults",
  level: "minimum",
  mustHold: ["INV1", "INV10"],
  async run(ctx) {
    const { expect } = ctx;
    await gatewayFaults(ctx, {});
    const background = BACKGROUND[ctx.scale] ?? 200;
    const people = await registerApplicants(ctx, "s01", 1 + background, {
      waivedPercent: 0,
      override: (i, a) => (i === 1 ? { ...a, name: "Lakshmi Devi", feeCategory: "general" } : { ...a, feeCategory: "general" }),
    });
    const orders = await pool(people, 16, async (p) => ({ p, order: await examOrder(ctx, p.candidateId) }));
    const [named, ...rest] = orders as [{ p: Registered; order: Order }, ...{ p: Registered; order: Order }[]];

    // The named applicant: the gateway takes the money but never answers; two callbacks follow, the second an hour later.
    await gatewayFaults(ctx, { timeoutNext: 1, callbackCopies: 2, callbackDelaysMs: [0, HOUR_MS] });
    const first = await payAs(ctx, named.p.candidateId, named.order.orderId);
    expect.equal(first.status, "pending", "pay after a gateway timeout must report pending, never failed");
    const second = await payAs(ctx, named.p.candidateId, named.order.orderId);
    expect(second.status === "pending" || second.status === "paid", `second pay must not fail or start over (got ${second.status})`);
    expect.equal(second.attemptId, first.attemptId, "a second pay while the first attempt is unresolved reuses that attempt");
    await gatewayFaults(ctx, {});

    // Declined on purpose, then paid with a new attempt.
    const declined = rest.slice(0, DECLINED);
    for (const d of declined) {
      await gatewayFaults(ctx, { declineNext: 1 });
      const r1 = await payAs(ctx, d.p.candidateId, d.order.orderId);
      expect.equal(r1.status, "failed", `declined payment of ${d.p.candidateId}`);
      await gatewayFaults(ctx, {});
      const r2 = await payAs(ctx, d.p.candidateId, d.order.orderId);
      expect(r2.status !== "failed" && r2.attemptId !== r1.attemptId, `second attempt after a decline of ${d.p.candidateId} must be new and not fail`);
    }
    // More timeouts, one at a time so each "next payment" is the intended one.
    const timeouts = rest.slice(DECLINED, DECLINED + TIMEOUTS);
    for (const t of timeouts) {
      await gatewayFaults(ctx, { timeoutNext: 1 });
      expect.equal((await payAs(ctx, t.p.candidateId, t.order.orderId)).status, "pending", `pay after a timeout for ${t.p.candidateId}`);
    }
    // Everyone else at once, every callback sent twice.
    const others = rest.slice(DECLINED + TIMEOUTS);
    await gatewayFaults(ctx, { callbackCopies: 2 });
    await pool(others, 10, async (o) => {
      const r = await payAs(ctx, o.p.candidateId, o.order.orderId);
      expect(r.status !== "failed", `pay of ${o.p.candidateId} failed with no fault injected`);
    });
    await gatewayFaults(ctx, {});

    // An hour of business time passes: the late callback arrives and the reconciler polls.
    await ctx.clock.advance(HOUR_MS + 60_000);
    await ctx.quiesce();
    await waitPaid(ctx, orders.map((o) => o.order.orderId));
    await ctx.quiesce();
    await waitConfirmed(ctx, people.map((p) => p.candidateId));

    const namedOrder = await orderOf(ctx, named.order.orderId);
    expect.equal(namedOrder.attempts.length, 1, "the named applicant's order has one attempt");
    expect.equal(namedOrder.attempts[0]?.status, "succeeded", "that attempt succeeded");
    for (const d of declined) {
      const o = await orderOf(ctx, d.order.orderId);
      expect.equal(o.attempts.map((a) => a.status).sort(), ["failed", "succeeded"], `declined then paid order of ${d.p.candidateId}`);
    }
    await pool(orders, 16, async ({ p, order }) => {
      const o = await orderOf(ctx, order.orderId);
      expect.equal(o.attempts.filter((a) => a.status === "succeeded").length, 1, `one succeeded attempt for ${p.candidateId}`);
    });
    const ledger = await gatewayLedger(ctx.sims.gateway);
    const namedCharges = ledger.filter((e) => e.kind === "charge" && e.orderRef === named.order.orderId);
    expect.equal(namedCharges.length, 1, "the gateway saw one charge for the named applicant's order (idempotent on the attempt)");

    for (const { p, order } of orders) ctx.world.payers.push({ candidateId: p.candidateId, orderId: order.orderId, expectPaid: true, declinedFirst: declined.some((d) => d.p.candidateId === p.candidateId) });
    // B must not share A's date of birth, or A's own page would look like a leak of B's.
    const b = [...rest].reverse().find((r) => r.p.applicant.dob !== named.p.applicant.dob) ?? named;
    ctx.world.probe = {
      a: probeCandidate(named.p.candidateId, { dob: named.p.applicant.dob, name: named.p.applicant.name, phone: named.p.applicant.phone, orderIds: [named.order.orderId] }),
      b: probeCandidate(b.p.candidateId, { dob: b.p.applicant.dob, name: b.p.applicant.name, phone: b.p.applicant.phone, orderIds: [b.order.orderId] }),
    };
    const evidence = await finish(ctx, {
      payers: orders.length, declinedThenPaid: declined.length, timeouts: 1 + timeouts.length, duplicateCallbacks: others.length + 1,
      namedCandidate: named.p.candidateId, gatewayCharges: ledger.filter((e) => e.kind === "charge").length,
    });
    return { faults: ["timeout", "2 callbacks", "+1h late", `${DECLINED} declined then paid`], evidence };
  },
};

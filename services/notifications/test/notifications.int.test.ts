import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signToken } from "@ph/platform";
import {
  advanceClock, candidateId, clockNow, countOf, ensureUp, fabricateContacts, http, isoAfter, killProc, ledgerOf, openPublisher, publishRevision,
  resetAll, setup, sleepMs, startProc, statsOf, waitFor, type Ctx, type LedgerItem, type Proc, type Publisher,
} from "./int-helpers.js";

// Short windows so a killed worker is taken over quickly; the vendor limits and timeouts stay at their real values.
const WORKER_ENV = { NOTIFY_TAKEOVER_SECONDS: "4", NOTIFY_SWEEP_STALE_SECONDS: "10" };
const SMS_WORKERS: Proc[] = [
  { kind: "worker", instance: 1, channel: "sms" },
  { kind: "worker", instance: 2, channel: "sms" },
];
const WA_WORKER: Proc = { kind: "worker", instance: 3, channel: "whatsapp" };
const SMS_TIMEOUT_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

let ctx: Ctx;
let pub: Publisher;
const started: Proc[] = [];

async function startAll(): Promise<void> {
  for (const [base, name] of [[ctx.sms, "sms"], [ctx.whatsapp, "whatsapp"]] as const) {
    if (await ensureUp(base, { kind: "sim", name })) started.push({ kind: "sim", name });
  }
  if (await ensureUp(ctx.api, { kind: "api" }, WORKER_ENV)) started.push({ kind: "api" });
  for (const w of [...SMS_WORKERS, WA_WORKER]) {
    startProc(w, WORKER_ENV);
    started.push(w);
  }
}

const countDeliveries = (where: ReturnType<typeof sql>): Promise<number> => countOf(ctx, sql`select count(*)::int as n from deliveries where ${where}`);

async function waitForContacts(n: number): Promise<void> {
  await waitFor(`${n} contacts`, async () => ((await countOf(ctx, sql`select count(*)::int as n from contacts`)) === n ? true : undefined), 120_000);
}

/** Every delivery has left `queued` and `sending`: each is accepted, delivered, unconfirmed or failed. */
async function waitForAllSent(total: number, timeoutMs: number): Promise<void> {
  await waitFor(`${total} deliveries sent`, async () => {
    const n = await countOf(ctx, sql`select count(*)::int as n from deliveries`);
    const open = await countDeliveries(sql`status in ('queued', 'sending')`);
    return n >= total && open === 0 ? true : undefined;
  }, timeoutMs, 500);
}

function duplicates(items: LedgerItem[]): string[] {
  const seen = new Map<string, number>();
  for (const i of items) {
    const key = `${i.candidateId}|${i.notificationId}|${i.channel}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);
}

beforeAll(async () => {
  ctx = setup();
  await startAll();
  await resetAll(ctx);
  pub = await openPublisher(ctx);
});

afterAll(async () => {
  await http(ctx.api, ctx.token, "PUT", "/control/faults", {});
  for (const p of [...SMS_WORKERS, WA_WORKER]) killProc(p);
  for (const p of started) if (p.kind !== "worker") killProc(p);
  await pub.close();
  await ctx.pool.end();
});

describe("scenario 13: a revision of 3,000 at 100 SMS per second with 2% silent drops", () => {
  const TOTAL = 3000;
  const ids = Array.from({ length: TOTAL }, (_, i) => candidateId(200_000 + i));
  const optedIn = (i: number): boolean => i % 10 === 0;
  let publishAt = "";

  it("creates nothing before the publish minute", async () => {
    await resetAll(ctx);
    await fabricateContacts(pub, ids, optedIn);
    await waitForContacts(TOTAL);
    publishAt = isoAfter(await clockNow(ctx), HOUR_MS);
    await publishRevision(pub, ids, { revisionNo: 1, kind: "final", publishAt, selected: (i) => i < 100 });
    await waitFor("the plan to be stored", async () => ((await countOf(ctx, sql`select count(*)::int as n from revision_plans where status = 'waiting'`)) === 1 ? true : undefined));
    await sleepMs(3000);
    expect(await countOf(ctx, sql`select count(*)::int as n from notifications`)).toBe(0);
    expect(await countOf(ctx, sql`select count(*)::int as n from deliveries`)).toBe(0);
    expect((await ledgerOf(ctx, ctx.sms)).length).toBe(0);
  });

  it("sends at most 100 SMS in any one second across 2 worker processes", async () => {
    await advanceClock(ctx, HOUR_MS + 1000);
    await waitFor("3,000 notifications", async () => ((await countOf(ctx, sql`select count(*)::int as n from notifications`)) === TOTAL ? true : undefined), 120_000);
    await waitForAllSent(TOTAL, 240_000);
    const stats = await statsOf(ctx, ctx.sms);
    const sms = await ledgerOf(ctx, ctx.sms);
    expect(sms.length).toBe(TOTAL - ids.filter((_, i) => optedIn(i)).length);
    const perSecond = new Map<number, number>();
    for (const i of sms) perSecond.set(i.second, (perSecond.get(i.second) ?? 0) + 1);
    expect(Math.max(...perSecond.values())).toBeLessThanOrEqual(100);
    expect(stats.maxAcceptedPerSecond).toBeLessThanOrEqual(100);
    // The limiter keeps the workers under the vendor limit, so the vendor refuses (almost) nothing.
    expect(stats.maxCallsPerSecond).toBeLessThanOrEqual(100);
    expect(stats.rejected).toBe(0);
    // Both worker processes really took part: the sends spread over more than 20 seconds at 100 a second.
    expect(perSecond.size).toBeGreaterThanOrEqual(20);
  });

  it("marks the confirmed ones delivered by receipt and leaves the silent drops accepted", async () => {
    const sms = await ledgerOf(ctx, ctx.sms);
    const dropped = sms.filter((i) => i.status === "dropped");
    expect(dropped.length).toBeGreaterThan(0);
    await waitFor("receipts", async () => {
      const accepted = await countDeliveries(sql`channel = 'sms' and status = 'accepted'`);
      return accepted === dropped.length ? true : undefined;
    }, 60_000);
  });

  it("sends every dropped candidate a WhatsApp message after the SMS timeout, and nobody twice on a channel", async () => {
    const dropped = (await ledgerOf(ctx, ctx.sms)).filter((i) => i.status === "dropped");
    await advanceClock(ctx, SMS_TIMEOUT_MS + 60_000);
    await waitFor("fallback deliveries", async () => {
      const fallback = await countDeliveries(sql`channel = 'whatsapp' and notification_id in (select notification_id from deliveries where channel = 'sms' and status = 'unconfirmed')`);
      return fallback === dropped.length ? true : undefined;
    }, 60_000);
    await waitForAllSent(TOTAL + dropped.length, 120_000);
    const wa = await ledgerOf(ctx, ctx.whatsapp);
    const waIds = new Set(wa.map((i) => i.candidateId));
    for (const d of dropped) expect(waIds.has(d.candidateId)).toBe(true);
    expect(duplicates(wa)).toEqual([]);
    expect(duplicates(await ledgerOf(ctx, ctx.sms))).toEqual([]);
    // Fallback goes to candidates who did not opt in too (C14): at least one dropped candidate is not opted in.
    expect(dropped.some((d) => !optedIn(ids.indexOf(d.candidateId)))).toBe(true);
    expect(wa.length).toBe(ids.filter((_, i) => optedIn(i)).length + dropped.length);
  });

  it("reaches every candidate on some channel once the late WhatsApp receipts arrive", async () => {
    await advanceClock(ctx, 25 * 60 * 1000);
    await waitFor("every notification delivered", async () => {
      const bad = await countOf(ctx, sql`
        select count(*)::int as n from notifications n
        where not exists (select 1 from deliveries d where d.notification_id = n.notification_id and d.status = 'delivered')`);
      return bad === 0 ? true : undefined;
    }, 90_000);
    const all = [...(await ledgerOf(ctx, ctx.sms)), ...(await ledgerOf(ctx, ctx.whatsapp))];
    const reached = new Set(all.filter((i) => i.status === "delivered").map((i) => i.candidateId));
    expect(reached.size).toBe(TOTAL);
    expect(duplicates(all)).toEqual([]);
    const summary = await http<{ notifications: number; deliveries: Record<string, number> }>(ctx.api, ctx.token, "GET", "/admin/notifications/summary");
    expect(summary.body.notifications).toBe(TOTAL);
    expect(summary.body.deliveries["queued"]).toBe(0);
    expect((await http<{ items: unknown[] }>(ctx.api, ctx.token, "GET", "/admin/unreached")).body.items).toEqual([]);
  });

  it("registers the INV9 self-checks with real counts and none failing", async () => {
    const { body } = await http<{ id: string; name: string; ok: boolean; checked: number; violations: number }[]>(ctx.api, ctx.token, "GET", "/ops/invariants");
    const inv9 = body.filter((c) => c.id === "INV9");
    expect(inv9.length).toBeGreaterThanOrEqual(3);
    for (const c of inv9) {
      expect(c.ok).toBe(true);
      expect(c.checked).toBeGreaterThan(0);
    }
  });

  it("tells a candidate about their own messages only", async () => {
    const dropped = (await ledgerOf(ctx, ctx.sms)).filter((i) => i.status === "dropped")[0];
    if (!dropped) throw new Error("no dropped message to look at");
    const mine = signToken({ sub: dropped.candidateId, role: "candidate" });
    const { body } = await http<{ items: { notificationId: string; kind: string; deliveries: { channel: string; status: string }[] }[] }>(ctx.api, mine, "GET", "/me/notifications");
    expect(body.items.length).toBe(1);
    expect(body.items[0]?.kind).toBe("result");
    expect(body.items[0]?.deliveries).toEqual([{ channel: "sms", status: "unconfirmed" }, { channel: "whatsapp", status: "delivered" }]);
    const other = signToken({ sub: candidateId(999_999), role: "candidate" });
    expect((await http<{ items: unknown[] }>(ctx.api, other, "GET", "/me/notifications")).body.items).toEqual([]);
    const anon = await fetch(`${ctx.api}/me/notifications`);
    expect(anon.status).toBe(401);
    expect((await http(ctx.api, mine, "GET", "/admin/unreached")).status).toBe(403);
  });
});

describe.each(["notify.before_send", "notify.after_send"])("a worker killed at %s", (point) => {
  const TOTAL = 400;
  const ids = Array.from({ length: TOTAL }, (_, i) => candidateId(300_000 + i));

  it("sends every message once, on each channel, with the vendor ledger as proof", async () => {
    await resetAll(ctx, 7);
    await http(ctx.sms, ctx.token, "PUT", "/control/faults", { dropPercent: 0 });
    await fabricateContacts(pub, ids, () => false);
    await waitForContacts(TOTAL);
    await http(ctx.api, ctx.token, "PUT", "/control/faults", { crashPoint: point, afterJobs: 120 });
    const publishAt = isoAfter(await clockNow(ctx), 60_000);
    await publishRevision(pub, ids, { revisionNo: 1, kind: "final", publishAt });
    await advanceClock(ctx, 120_000);
    // The plan fires once a worker has died: it removes its own fault plan.
    await waitFor("a worker to die", async () => (Object.keys((await http<Record<string, unknown>>(ctx.api, ctx.token, "GET", "/control/faults")).body).length === 0 ? true : undefined), 120_000);
    // A person (or the container runtime) starts the dead worker again. tsx watch outlives the crashed process, so both are restarted cleanly.
    for (const w of SMS_WORKERS) killProc(w);
    for (const w of SMS_WORKERS) startProc(w, WORKER_ENV);
    await waitForAllSent(TOTAL, 180_000);
    const sms = await ledgerOf(ctx, ctx.sms);
    expect(duplicates(sms)).toEqual([]);
    expect(sms.length).toBe(TOTAL);
    expect(new Set(sms.map((i) => i.candidateId)).size).toBe(TOTAL);
    expect(await countDeliveries(sql`status = 'failed'`)).toBe(0);
    expect(await countDeliveries(sql`channel = 'whatsapp'`)).toBe(0);
  });
});

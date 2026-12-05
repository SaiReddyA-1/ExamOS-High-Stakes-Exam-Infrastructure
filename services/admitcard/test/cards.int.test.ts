import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storage } from "@ph/platform";
import {
  apiIsUp, candidateId, countOf, fabricate, http, killProc, openPublisher, putPhoto, setup, startProc, waitFor,
  waitForProjections, type Ctx, type Publisher,
} from "./int-helpers.js";

// A short sweeper window (the lowest the settings allow) so the "only lost jobs are sent again" rule is exercised within a test run.
const WORKER_ENV = { ADMITCARD_SWEEP_STALE_SECONDS: "10", ADMITCARD_SWEEP_INTERVAL_MS: "1000", ADMITCARD_PREFETCH: "4" };
const BULK = 1000;
const PREFETCH = 4;

interface RunView { runId: string; total: number; done: number; pending: number; status: string }
interface QueuesBody { queues: { name: string; ready: number; unacked: number }[] }
interface VerifyBody { valid: boolean; status: string; cardVersion: number | null; candidateId: string | null }

let ctx: Ctx;
let pub: Publisher;
let startedApi = false;

async function queueDepth(): Promise<number> {
  const { body } = await http<QueuesBody>(ctx, "GET", "/ops/queues");
  const q = body.queues.find((x) => x.name === "admitcard.generate");
  return (q?.ready ?? 0) + (q?.unacked ?? 0);
}

async function startRunAndWait(total: number, onProgress?: (run: RunView) => Promise<void>): Promise<RunView> {
  const started = await http<{ runId: string; total: number }>(ctx, "POST", "/admin/admit-cards/runs");
  expect(started.status).toBe(202);
  expect(started.body.total).toBe(total);
  return waitFor("run to complete", async () => {
    const { body } = await http<RunView>(ctx, "GET", `/admin/admit-cards/runs/${started.body.runId}`);
    if (onProgress) await onProgress(body);
    return body.status === "completed" ? body : undefined;
  }, 280_000, 400);
}

async function cardsFor(ids: string[]): Promise<{ candidate_id: string; version: number; status: string; object_key: string; qr_token: string }[]> {
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `);
  const { rows } = await ctx.db.execute<{ candidate_id: string; version: number; status: string; object_key: string; qr_token: string }>(
    sql`select candidate_id, version, status, object_key, qr_token from admit_cards where candidate_id in (${list}) order by candidate_id, version`);
  return rows;
}

async function assertObjectsExist(keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 50) {
    const found = await Promise.all(keys.slice(i, i + 50).map((k) => storage.exists("admit-cards", k)));
    expect(found.every(Boolean)).toBe(true);
  }
}

beforeAll(async () => {
  ctx = setup();
  if (!(await apiIsUp(ctx))) {
    startProc("api", 1);
    startedApi = true;
    await waitFor("api", async () => ((await apiIsUp(ctx)) ? true : undefined), 150_000, 500);
  }
  await http(ctx, "PUT", "/control/faults", {});
  await http(ctx, "POST", "/control/reset");
  await putPhoto();
  pub = await openPublisher(ctx);
  startProc("worker", 1, WORKER_ENV);
  startProc("worker", 2, WORKER_ENV);
});

afterAll(async () => {
  await http(ctx, "PUT", "/control/faults", {});
  killProc("worker", 1);
  killProc("worker", 2);
  if (startedApi) killProc("api", 1);
  await pub.close();
  await ctx.pool.end();
});

describe("scenario 4: bulk run with a worker killed halfway", () => {
  const ids = Array.from({ length: BULK }, (_, i) => candidateId(100_000 + i));

  it("issues exactly one valid card per candidate with every PDF in storage", async () => {
    await fabricate(pub, ids);
    await waitForProjections(ctx, ids);
    let killed = false;
    let maxDepth = 0;
    const run = await startRunAndWait(BULK, async (r) => {
      maxDepth = Math.max(maxDepth, await queueDepth());
      if (!killed && r.done >= BULK * 0.4) {
        killed = true;
        killProc("worker", 2);
      }
    });
    expect(killed).toBe(true);
    expect(run).toMatchObject({ total: BULK, done: BULK, pending: 0 });

    const cards = await cardsFor(ids);
    expect(cards).toHaveLength(BULK);
    expect(new Set(cards.map((c) => c.candidate_id)).size).toBe(BULK);
    expect(cards.every((c) => c.status === "valid" && c.version === 1)).toBe(true);
    expect(new Set(cards.map((c) => c.qr_token)).size).toBe(BULK);
    await assertObjectsExist(cards.map((c) => c.object_key));
    // one issued event per card, none twice
    const issued = await countOf(ctx, sql`select count(distinct envelope->'payload'->>'cardId')::int as n from outbox where envelope->>'type' = 'admitcard.issued'`);
    const issuedRows = await countOf(ctx, sql`select count(*)::int as n from outbox where envelope->>'type' = 'admitcard.issued'`);
    expect(issued).toBe(BULK);
    expect(issuedRows).toBe(BULK);
    // the sweeper (10 s window here) never re-enqueued the whole backlog: the queue held the jobs plus a few resends
    expect(maxDepth).toBeLessThanOrEqual(BULK + PREFETCH * 4);
  });

  it("serves the export in pages and checks every card as valid through the QR route", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q: string = cursor === null ? "?limit=300" : `?limit=300&cursor=${cursor}`;
      const page = await http<{ items: { candidateId: string; version: number }[]; nextCursor: string | null }>(ctx, "GET", `/admin/admit-cards/cards${q}`);
      seen.push(...page.body.items.map((i) => `${i.candidateId}:${i.version}`));
      cursor = page.body.nextCursor;
    } while (cursor !== null);
    expect(seen).toHaveLength(BULK);
    expect([...seen].sort()).toEqual(seen);
    const [one] = await cardsFor([ids[0] ?? ""]);
    const v = await fetch(`${ctx.base}/public/verify/${one?.qr_token}`);
    expect(await v.json()).toMatchObject({ valid: true, status: "valid", cardVersion: 1, candidateId: ids[0] });
  });

  it("refuses a second run while one is in progress, and a run with nothing to do completes at once", async () => {
    const extra = [candidateId(200_000), candidateId(200_001)];
    await fabricate(pub, extra, 5000);
    await waitForProjections(ctx, extra);
    const first = await http<{ runId: string; total: number }>(ctx, "POST", "/admin/admit-cards/runs");
    expect(first.status).toBe(202);
    const second = await http<{ error: { code: string; blockers?: { runId: string }[] } }>(ctx, "POST", "/admin/admit-cards/runs");
    // either the first run is still going (409 naming it) or it already finished (a new, empty run)
    if (second.status === 409) {
      expect(second.body.error.code).toBe("RUN_ACTIVE");
      expect(second.body.error.blockers?.[0]?.runId).toBe(first.body.runId);
    } else {
      expect(second.status).toBe(202);
    }
    await waitFor("extra cards", async () => ((await cardsFor(extra)).length === 2 ? true : undefined), 60_000);
    const empty = await startRunAndWait(0);
    expect(empty).toMatchObject({ total: 0, done: 0, pending: 0 });
  });
});

describe("duplicate delivery, stale jobs and supersede", () => {
  async function insertJob(id: string, version: number, reason: "bulk" | "reallocated" = "bulk"): Promise<void> {
    await ctx.db.execute(sql`insert into card_jobs (candidate_id, card_version, reason, priority, status, trace_id) values (${id}, ${version}, ${reason}, 1, 'pending', 'int-test-trace')`);
  }

  it("issues one card when the same job is delivered three times at once", async () => {
    const id = candidateId(300_001);
    await fabricate(pub, [id], 6000);
    await waitForProjections(ctx, [id]);
    await insertJob(id, 1);
    await Promise.all([1, 2, 3].map(() => pub.job({ candidateId: id, cardVersion: 1 })));
    await waitFor("card", async () => ((await cardsFor([id])).length >= 1 ? true : undefined));
    await new Promise((r) => setTimeout(r, 3000));
    expect(await cardsFor([id])).toHaveLength(1);
    expect(await countOf(ctx, sql`select count(*)::int as n from outbox where envelope->>'type' = 'admitcard.issued' and envelope->>'subject' = ${id}`)).toBe(1);
  });

  it("does not let a stale job for v1 replace the card of v2", async () => {
    const id = candidateId(300_002);
    await fabricate(pub, [id], 6100);
    await waitForProjections(ctx, [id]);
    await insertJob(id, 1);
    await insertJob(id, 2, "reallocated");
    await pub.job({ candidateId: id, cardVersion: 2 });
    await waitFor("v2", async () => ((await cardsFor([id])).some((c) => c.version === 2) ? true : undefined));
    await pub.job({ candidateId: id, cardVersion: 1 });
    await waitFor("v1 job closed", async () => (await countOf(ctx, sql`select count(*)::int as n from card_jobs where candidate_id = ${id} and card_version = 1 and status = 'done'`)) === 1 ? true : undefined);
    const cards = await cardsFor([id]);
    expect(cards.map((c) => `${c.version}:${c.status}`)).toEqual(["2:valid"]);
  });

  it("supersedes the old card in the same transaction, emits invalidated once, and the old QR token shows invalid", async () => {
    const id = candidateId(300_003);
    await fabricate(pub, [id], 6200);
    await waitForProjections(ctx, [id]);
    await insertJob(id, 1);
    await pub.job({ candidateId: id, cardVersion: 1 });
    await waitFor("v1", async () => ((await cardsFor([id])).length === 1 ? true : undefined));
    const [old] = await cardsFor([id]);
    await insertJob(id, 2, "reallocated");
    await pub.job({ candidateId: id, cardVersion: 2 });
    await waitFor("v2", async () => ((await cardsFor([id])).length === 2 ? true : undefined));
    const cards = await cardsFor([id]);
    expect(cards.map((c) => `${c.version}:${c.status}`)).toEqual(["1:superseded", "2:valid"]);
    expect(await countOf(ctx, sql`select count(*)::int as n from outbox where envelope->>'type' = 'admitcard.invalidated' and envelope->>'subject' = ${id}`)).toBe(1);
    const oldCheck = (await (await fetch(`${ctx.base}/public/verify/${old?.qr_token}`)).json()) as VerifyBody;
    expect(oldCheck).toMatchObject({ valid: false, status: "superseded", candidateId: null });
    const newCheck = (await (await fetch(`${ctx.base}/public/verify/${cards[1]?.qr_token}`)).json()) as VerifyBody;
    expect(newCheck).toMatchObject({ valid: true, cardVersion: 2 });
    const unknown = (await (await fetch(`${ctx.base}/public/verify/AAAAAAAAAAAAAAAAAAAAAA`)).json()) as VerifyBody;
    expect(unknown.valid).toBe(false);
  });

  it("the database refuses a second valid card for one candidate", async () => {
    const id = candidateId(300_003);
    await expect(
      ctx.db.execute(sql`insert into admit_cards (card_id, candidate_id, version, assignment_version, photo_version, object_key, qr_token, status, issued_at)
        values (gen_random_uuid(), ${id}, 9, 1, 1, 'x', 'dup-token-1234567890ab', 'valid', now())`),
    ).rejects.toThrow();
  });

  it("the database refuses a second card with the same candidate and version", async () => {
    const id = candidateId(300_003);
    await expect(
      ctx.db.execute(sql`insert into admit_cards (card_id, candidate_id, version, assignment_version, photo_version, object_key, qr_token, status, issued_at)
        values (gen_random_uuid(), ${id}, 1, 1, 1, 'x', 'dup-token-1234567890cd', 'superseded', now())`),
    ).rejects.toThrow();
  });
});

describe("lost work is found by the sweeper", () => {
  it("sends a job again when its message never reached the queue", async () => {
    const id = candidateId(300_010);
    await fabricate(pub, [id], 6300);
    await waitForProjections(ctx, [id]);
    // a job row with no message anywhere: what a broker that lost the message would leave behind
    await ctx.db.execute(sql`insert into card_jobs (candidate_id, card_version, reason, priority, status, trace_id, enqueued_at) values (${id}, 1, 'bulk', 1, 'pending', 'int-test-trace', now() - interval '10 minutes')`);
    await waitFor("card from the sweeper", async () => ((await cardsFor([id])).length === 1 ? true : undefined), 90_000, 500);
  });
});

describe("crash between upload and commit", () => {
  const ids = Array.from({ length: 60 }, (_, i) => candidateId(400_000 + i));

  it("a worker killed after the upload leaves no gap and no duplicate once the run finishes", async () => {
    startProc("worker", 2, WORKER_ENV);
    await fabricate(pub, ids, 7000);
    await waitForProjections(ctx, ids);
    await http(ctx, "PUT", "/control/faults", { crashPoint: "admitcard.after_upload", afterJobs: 10 });
    await startRunAndWait(60);
    // the plan is removed by the process that claimed it, so an empty plan means a worker really died
    const plan = await http<Record<string, unknown>>(ctx, "GET", "/control/faults");
    expect(plan.body).toEqual({});
    const cards = await cardsFor(ids);
    expect(cards).toHaveLength(60);
    expect(new Set(cards.map((c) => c.candidate_id)).size).toBe(60);
    expect(cards.every((c) => c.status === "valid")).toBe(true);
    await assertObjectsExist(cards.map((c) => c.object_key));
    expect(await countOf(ctx, sql`select count(*)::int as n from outbox where envelope->>'type' = 'admitcard.issued' and envelope->>'subject' in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)).toBe(60);
  });

  it("self-checks hold with a real population", async () => {
    const checks = await http<{ id: string; ok: boolean; checked: number }[]>(ctx, "GET", "/ops/invariants");
    expect(checks.body.length).toBeGreaterThanOrEqual(2);
    for (const c of checks.body) {
      expect(c.ok).toBe(true);
      expect(c.checked).toBeGreaterThan(0);
    }
  });
});

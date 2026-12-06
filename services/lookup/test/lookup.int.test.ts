import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redis, signToken, storage } from "@ph/platform";
import {
  advanceClock, apiIsUp, candidateId, confirmed, dobOf, http, inChunks, killProc, openPublisher, putSnapshot, qrToken, setup,
  snapshotEntry, startProc, tokenFor, waitFor, type Ctx, type Publisher,
} from "./int-helpers.js";

const N = 1000;
interface Lookup { published: boolean; publishAt?: string | null; now: string; current?: { revisionNo: number; entry: { raw: string } }; revisions?: unknown[] }
interface Verify { valid: boolean; status: string; cardVersion: number | null; candidateId: string | null }
interface Status { candidateId: string; now: string; timeline: { type: string; summary: Record<string, unknown> }[]; card: { state: string; version?: number } }

let ctx: Ctx;
let pub: Publisher;
let startedApi = false;
let startedProjector = false;

const lookup = (n: number, dob = dobOf(n)) => http<Lookup>(ctx, "POST", "/public/results/lookup", { token: null, body: { candidateId: candidateId(n), dob } });
const verify = (token: string) => http<Verify>(ctx, "GET", `/public/verify/${token}`, { token: null });
const status = (n: number) => http<Status>(ctx, "GET", "/me/status", { token: tokenFor(candidateId(n)) });
const countRows = async (q: ReturnType<typeof sql>): Promise<number> => Number((await ctx.db.execute<{ n: number }>(q)).rows[0]?.n ?? 0);

async function resultKeys(): Promise<string[]> {
  return redis.keys("res:*");
}

beforeAll(async () => {
  ctx = setup();
  if (!(await apiIsUp(ctx))) {
    startProc("api");
    startedApi = true;
    await waitFor("api", async () => ((await apiIsUp(ctx)) ? true : undefined), 150_000, 500);
  }
  const procs = spawnCheck();
  if (!procs) {
    startProc("projector");
    startedProjector = true;
  }
  await http(ctx, "PUT", "/control/faults", { body: {} });
  await http(ctx, "POST", "/control/reset", { body: {} });
  pub = await openPublisher(ctx);
}, 300_000);

function spawnCheck(): boolean {
  return process.env.LOOKUP_PROJECTOR_UP === "1";
}

afterAll(async () => {
  await pub?.close();
  await http(ctx, "POST", "/control/clock", { body: { reset: true } });
  if (startedProjector) killProc("projector");
  if (startedApi) killProc("api");
  await ctx.pool.end();
}, 60_000);

describe("publish gate with scoring stopped", () => {
  let publishAt: string;
  let approvedEventId: string;

  it("loads a snapshot of 1,000 results ahead of its publish minute", async () => {
    for (let i = 1; i <= N; i += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, k) => pub.event("application.confirmed", candidateId(i + k), confirmed(i + k))));
    }
    const snap = await putSnapshot(1, Array.from({ length: N }, (_, i) => snapshotEntry(i + 1)));
    const now = (await http<{ now: string }>(ctx, "POST", "/control/clock", { body: { advanceMs: 0 } })).body.now;
    publishAt = new Date(Date.parse(now) + 10 * 60_000).toISOString();
    approvedEventId = randomUUID();
    await pub.event("result.revision.approved", "revision-1", {
      revisionNo: 1, kind: "provisional", reason: "first publication", publishAt, snapshot: snap, keyVersions: { S1: 1, S2: 1, S3: 1 },
      normalisationVersion: 1, supersedes: null, changedCount: 0,
    }, 1, approvedEventId);
    await waitFor("snapshot loaded", async () => ((await countRows(sql`select count(*)::int as n from revisions where loaded`)) === 1 ? true : undefined), 120_000);
    expect(await countRows(sql`select count(*)::int as n from result_entries where revision_no = 1`)).toBe(N);
    await waitFor("candidates", async () => ((await countRows(sql`select count(*)::int as n from candidates`)) === N ? true : undefined), 120_000);
  }, 300_000);

  it("shows nothing of the revision for 1,000 correct pairs before publishAt, on every route", async () => {
    await new Promise((r) => setTimeout(r, 1200)); // the revisions list is kept for 1 s
    const ids = Array.from({ length: N }, (_, i) => i + 1);
    const lookups = await inChunks(ids, 40, (n) => lookup(n));
    for (const r of lookups) {
      expect(r.status).toBe(200);
      expect(r.body.published).toBe(false);
      expect(r.body.publishAt).toBe(publishAt);
      expect(JSON.stringify(r.body)).not.toMatch(/"raw"|"rank"|"correct"/);
    }
    const sample = ids.filter((n) => n % 10 === 0);
    const mine = await inChunks(sample, 20, async (n) => ({
      results: await http<Lookup>(ctx, "GET", "/me/results", { token: tokenFor(candidateId(n)) }),
      status: await status(n),
      help: await http<{ timeline: { type: string }[] }>(ctx, "GET", `/helpdesk/candidates/${candidateId(n)}`, { token: signToken({ sub: "help1", role: "helpdesk" }) }),
    }));
    for (const m of mine) {
      expect(m.results.body.published).toBe(false);
      expect(m.status.body.timeline.some((t) => t.type === "result.revision.approved")).toBe(false);
      expect(m.help.body.timeline.some((t) => t.type === "result.revision.approved")).toBe(false);
    }
    expect(await resultKeys()).toEqual([]);
    expect(await countRows(sql`select count(*)::int as n from timeline where type like 'result%'`)).toBe(0);
  }, 300_000);

  it("registers INV6, INV7 and INV8 self-checks that pass", async () => {
    const r = await http<{ id: string; ok: boolean }[]>(ctx, "GET", "/ops/invariants");
    expect(r.status).toBe(200);
    for (const id of ["INV6", "INV7", "INV8"]) expect(r.body.some((c) => c.id === id)).toBe(true);
    expect(r.body.filter((c) => !c.ok)).toEqual([]);
  });

  it("returns every result after the clock passes publishAt", async () => {
    await advanceClock(ctx, 10 * 60_000 + 1000);
    const ids = Array.from({ length: N }, (_, i) => i + 1);
    const lookups = await inChunks(ids, 40, (n) => lookup(n));
    for (const [i, r] of lookups.entries()) {
      expect(r.status).toBe(200);
      expect(r.body.published).toBe(true);
      expect(r.body.current?.entry.raw).toBe("100.00");
      expect(r.body.revisions).toHaveLength(1);
      expect(r.body.current?.revisionNo, `candidate ${i + 1}`).toBe(1);
    }
    const mine = await http<{ revisions: unknown[] }>(ctx, "GET", "/me/results", { token: tokenFor(candidateId(5)) });
    expect(mine.body.revisions).toHaveLength(1);
    const st = await status(5);
    const line = st.body.timeline.find((t) => t.type === "result.revision.approved");
    expect(line?.summary).toMatchObject({ revisionNo: 1, kind: "provisional" });
    expect(JSON.stringify(line)).not.toContain("100.00");
    expect((await resultKeys()).length).toBeGreaterThan(0);
    const checks = await http<{ id: string; ok: boolean }[]>(ctx, "GET", "/ops/invariants");
    expect(checks.body.filter((c) => !c.ok)).toEqual([]);
  }, 300_000);
});

describe("failed attempts", () => {
  it("answers 404 for a wrong date and an unknown id alike, and 429 after 5 failures", async () => {
    const wrong = await lookup(7, "2001-02-03");
    const unknown = await http(ctx, "POST", "/public/results/lookup", { token: null, body: { candidateId: "C9999999", dob: "2001-02-03" } });
    expect(wrong.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect((wrong.body as unknown as { error: { code: string; message: string } }).error.message)
      .toBe((unknown.body as unknown as { error: { code: string; message: string } }).error.message);
    for (let i = 0; i < 3; i += 1) await lookup(7, "2001-02-03");
    expect((await lookup(7, "2001-02-03")).status).toBe(404);
    const blocked = await lookup(7);
    expect(blocked.status).toBe(429);
    expect((await lookup(8)).status).toBe(200);
  });
});

describe("admit cards and the QR check", () => {
  const card = (id: string, cardId: string, version: number, token: string) => ({
    cardId, candidateId: id, cardVersion: version, assignmentVersion: version, photoVersion: 1, objectKey: `cards/${cardId}.pdf`, qrToken: token,
    reason: "bulk", centreId: "K1", centreName: "North School", shiftId: "S2", seatNo: 10 + version, maskedName: "T*** P****", issuedAt: new Date().toISOString(),
  });
  const invalidated = (id: string, cardId: string, version: number, token = "") => ({ cardId, candidateId: id, cardVersion: version, status: "superseded", reason: `replaced ${token}`, at: new Date().toISOString() });
  const settled = async (token: string, want: string): Promise<Verify> => waitFor(`${token} ${want}`, async () => {
    const v = (await verify(token)).body;
    return v.status === want ? v : undefined;
  }, 60_000, 300);

  it("an old QR token is invalid when the invalidation arrives after the new issue", async () => {
    const id = candidateId(11);
    const t1 = qrToken("a1");
    const t2 = qrToken("a2");
    await pub.event("admitcard.issued", id, card(id, "card-a1", 1, t1));
    await settled(t1, "valid");
    await pub.event("admitcard.issued", id, card(id, "card-a2", 2, t2));
    await settled(t1, "superseded");
    await pub.event("admitcard.invalidated", id, invalidated(id, "card-a1", 1));
    await settled(t2, "valid");
    expect((await verify(t1)).body).toMatchObject({ valid: false, status: "superseded", candidateId: null });
  });

  it("an old QR token is invalid when the invalidation arrives before the old card was even issued", async () => {
    const id = candidateId(12);
    const t1 = qrToken("b1");
    const t2 = qrToken("b2");
    await pub.event("admitcard.invalidated", id, invalidated(id, "card-b1", 1));
    await pub.event("admitcard.issued", id, card(id, "card-b2", 2, t2));
    await settled(t2, "valid");
    await pub.event("admitcard.issued", id, card(id, "card-b1", 1, t1));
    const v1 = await settled(t1, "superseded");
    expect(v1.valid).toBe(false);
    expect((await verify(t2)).body.valid).toBe(true);
  });

  it("an old card issued after the new one never becomes valid, with or without an invalidation", async () => {
    const id = candidateId(13);
    const t1 = qrToken("c1");
    const t2 = qrToken("c2");
    await pub.event("admitcard.issued", id, card(id, "card-c2", 2, t2), 1);
    await settled(t2, "valid");
    await pub.event("admitcard.issued", id, card(id, "card-c1", 1, t1), 1);
    await settled(t1, "superseded");
    expect(await countRows(sql`select count(*)::int as n from cards where candidate_id = ${id} and status = 'valid'`)).toBe(1);
  });

  it("reads version 2 of admitcard.issued and gives the status page its card and seat facts", async () => {
    const id = candidateId(14);
    const t = qrToken("d1");
    await pub.event("seat.assigned", id, {
      candidateId: id, assignmentVersion: 1, centre: { id: "K1", name: "North School", address: "1 Main Road", district: "D1" },
      shift: { id: "S2", date: "2026-12-20", reportingTime: "08:00" }, seatNo: 17, seatType: "general", reason: "initial", runId: "r1", previous: null,
    });
    await pub.event("admitcard.issued", id, {
      card: { id: "card-d1", version: 1, objectKey: "cards/card-d1.pdf", qrToken: t, issuedAt: new Date().toISOString() },
      candidate: { id, maskedName: "T*** P****" },
      seat: { centreId: "K1", centreName: "North School", shiftId: "S2", seatNo: 17, assignmentVersion: 1 },
      photoVersion: 1, cause: "bulk",
    }, 2);
    await settled(t, "valid");
    const st = await waitFor("status", async () => {
      const s = await status(14);
      return s.body.timeline.some((x) => x.type === "admitcard.issued") && s.body.timeline.some((x) => x.type === "seat.assigned") ? s : undefined;
    });
    const seat = st.body.timeline.find((x) => x.type === "seat.assigned");
    expect(seat?.summary).toMatchObject({ centreName: "North School", shiftId: "S2", seatNo: 17 });
    expect(st.body.timeline.find((x) => x.type === "admitcard.issued")?.summary).toMatchObject({ version: 1, cardVersion: 1 });
    expect(st.body.card).toMatchObject({ state: "ready", version: 1 });
    expect(Date.parse(st.body.now)).toBeGreaterThan(0);
  });

  it("shows a card in the queue and then in progress, as 'n of total generated'", async () => {
    const id = candidateId(15);
    await pub.event("seat.assigned", id, {
      candidateId: id, assignmentVersion: 1, centre: { id: "K1", name: "North School", address: "1 Main Road", district: "D1" },
      shift: { id: "S2", date: "2026-12-20", reportingTime: "08:00" }, seatNo: 18, seatType: "general", reason: "initial", runId: "r1", previous: null,
    });
    const queued = await waitFor("queued", async () => ((await status(15)).body.card.state === "queued" ? (await status(15)).body : undefined));
    expect(queued.card.state).toBe("queued");
    await pub.event("admitcard.run.started", "run-1", { runId: "run-1", total: 5000 });
    const generating = await waitFor("generating", async () => {
      const s = (await status(15)).body;
      return s.card.state === "generating" ? s : undefined;
    }, 30_000, 500);
    expect((generating.card as unknown as { progress: string }).progress).toMatch(/^\d+ of 5000 generated$/);
  });

  it("streams the PDF of the valid card and answers 404 when there is none", async () => {
    await storage.ensureBucket("admit-cards");
    await storage.put("admit-cards", "cards/card-d1.pdf", Buffer.from("%PDF-1.4 test"), "application/pdf");
    const ok = await fetch(`${ctx.base}/me/admit-card/download`, { headers: { authorization: `Bearer ${tokenFor(candidateId(14))}` } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(await ok.text()).toBe("%PDF-1.4 test");
    const none = await http(ctx, "GET", "/me/admit-card/download", { token: tokenFor(candidateId(900)) });
    expect(none.status).toBe(404);
  });
});

describe("helpdesk, departments, alerts", () => {
  it("masks the candidate, writes an access log row and refuses a candidate token", async () => {
    const help = signToken({ sub: "help1", role: "helpdesk" });
    const before = await countRows(sql`select count(*)::int as n from access_log`);
    const r = await http<{ maskedName: string; maskedPhone: string }>(ctx, "GET", `/helpdesk/candidates/${candidateId(3)}`, { token: help });
    expect(r.status).toBe(200);
    expect(r.body.maskedName).toBe("T*** P***** 3");
    expect(r.body.maskedPhone).toBe("XXXXXX0000");
    expect(JSON.stringify(r.body)).not.toContain("Test Person");
    expect(await countRows(sql`select count(*)::int as n from access_log where staff_user = 'help1' and candidate_id = ${candidateId(3)}`)).toBe(1);
    expect(await countRows(sql`select count(*)::int as n from access_log`)).toBe(before + 1);
    expect((await http(ctx, "GET", `/helpdesk/candidates/${candidateId(3)}`, { token: tokenFor(candidateId(3)) })).status).toBe(403);
    expect((await http(ctx, "GET", `/helpdesk/candidates/C7777777`, { token: help })).status).toBe(404);
  });

  it("lists selections of a published revision for the department of the token only", async () => {
    const snap = await putSnapshot(2, [
      snapshotEntry(1, { rank: 1, selectedPost: "P01", departmentId: "D-A", raw: "120.00" }),
      snapshotEntry(2, { rank: 2, selectedPost: "P02", departmentId: "D-B", raw: "110.00" }),
      snapshotEntry(3, { rank: 3, selectedPost: null }),
    ]);
    const now = (await http<{ now: string }>(ctx, "POST", "/control/clock", { body: { advanceMs: 0 } })).body.now;
    const later = new Date(Date.parse(now) + 5 * 60_000).toISOString();
    await pub.event("result.revision.approved", "revision-2", {
      revisionNo: 2, kind: "correction", reason: "normalisation corrected", publishAt: later, snapshot: snap, keyVersions: { S1: 1, S2: 1, S3: 1 },
      normalisationVersion: 2, supersedes: 1, changedCount: 2,
    });
    await pub.event("selection.changed", "D-A", {
      departmentId: "D-A", seq: 1, revisionNo: 2, reason: "correction", publishAt: later,
      added: [{ candidateId: candidateId(1), postCode: "P01", rank: 1 }], removed: [],
    });
    await waitFor("revision 2", async () => ((await countRows(sql`select count(*)::int as n from revisions where loaded and revision_no = 2`)) === 1 ? true : undefined), 60_000);
    const dept = signToken({ sub: "dept-a", role: "department", departmentId: "D-A" });
    await new Promise((r) => setTimeout(r, 1200));
    // not yet published: the revision does not exist for a department, and the change feed is empty
    expect((await http(ctx, "GET", "/departments/me/selections?revision=2", { token: dept })).status).toBe(404);
    expect((await http<{ items: unknown[] }>(ctx, "GET", "/departments/me/changes?sinceSeq=0", { token: dept })).body.items).toHaveLength(0);
    // and the candidate still sees revision 1 only
    expect((await lookup(1)).body.revisions).toHaveLength(1);
    await advanceClock(ctx, 6 * 60_000);
    await new Promise((r) => setTimeout(r, 1200));
    const sel = await http<{ revisionNo: number; items: { candidateId: string; postCode: string }[] }>(ctx, "GET", "/departments/me/selections", { token: dept });
    expect(sel.body).toEqual({ revisionNo: 2, items: [{ candidateId: candidateId(1), postCode: "P01", rank: 1 }] });
    const changes = await http<{ items: { seq: number }[] }>(ctx, "GET", "/departments/me/changes?sinceSeq=0", { token: dept });
    expect(changes.body.items.map((i) => i.seq)).toEqual([1]);
    expect((await http(ctx, "GET", "/departments/me/selections", { token: tokenFor(candidateId(1)) })).status).toBe(403);
    const after = await lookup(1);
    expect(after.body.revisions).toHaveLength(2);
    expect(after.body.current?.revisionNo).toBe(2);
    expect(after.body.current?.entry.raw).toBe("120.00");
  }, 120_000);

  it("keeps alerts and counts for the controller console", async () => {
    await pub.event("ops.alert", "x", { code: "TEST_ALERT", severity: "warning", message: "something to look at", context: { queue: "q" } });
    const alerts = await waitFor("alert", async () => {
      const r = await http<{ items: { code: string; acknowledged: boolean; occurredAt: string }[] }>(ctx, "GET", "/admin/alerts");
      return r.body.items.some((a) => a.code === "TEST_ALERT") ? r.body : undefined;
    });
    expect(alerts.items.find((a) => a.code === "TEST_ALERT")).toMatchObject({ acknowledged: false });
    const ov = await http<{ counts: Record<string, number> }>(ctx, "GET", "/admin/overview");
    expect(ov.body.counts.candidates).toBeGreaterThanOrEqual(N);
    expect(ov.body.counts.revisionsApproved).toBe(2);
    expect((await http(ctx, "GET", "/admin/overview", { token: tokenFor(candidateId(1)) })).status).toBe(403);
    expect((await http(ctx, "GET", "/admin/alerts", { token: null })).status).toBe(401);
  });
});

describe("public self-check summary", () => {
  it("returns counts and verdicts only, and reuses one answer for a few seconds", async () => {
    const a = await http<{ generatedAt: string; totals: { services: number }; services: { service: string; checks: Record<string, unknown>[] }[] }>(ctx, "GET", "/public/invariants", { token: null });
    expect(a.status).toBe(200);
    expect(a.body.totals.services).toBe(8);
    expect(a.body.services.find((s) => s.service === "lookup")?.checks.length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(a.body)).not.toContain("sample");
    for (const s of a.body.services) for (const c of s.checks) expect(Object.keys(c).sort()).toEqual(["checked", "id", "name", "ok", "violations"]);
    const b = await http<{ generatedAt: string }>(ctx, "GET", "/public/invariants", { token: null });
    expect(b.body.generatedAt).toBe(a.body.generatedAt);
  });
});

describe("rebuild and synthetic data", () => {
  it("gives identical tables after a rebuild from the event log", async () => {
    const r = await http<{ replayed: number; identical: boolean; before: Record<string, { rows: number; md5: string }>; after: Record<string, { rows: number; md5: string }> }>(
      ctx, "POST", "/admin/rebuild", { body: {} },
    );
    expect(r.status).toBe(200);
    expect(r.body.replayed).toBeGreaterThan(N);
    expect(r.body.identical).toBe(true);
    expect(r.body.after.result_entries?.rows).toBe(N + 3);
    expect(r.body.after.candidates?.rows).toBe(N);
    expect(r.body.after.cards?.rows).toBeGreaterThanOrEqual(6);
    const again = await lookup(2);
    expect(again.status).toBe(200);
    expect(again.body.published).toBe(true);
  }, 300_000);

  it("a replayed fact changes nothing", async () => {
    const before = await countRows(sql`select count(*)::int as n from event_log`);
    const id = randomUUID();
    const payload = { code: "TWICE", severity: "info", message: "same fact twice", context: {} };
    await pub.event("ops.alert", "x", payload, 1, id);
    await pub.event("ops.alert", "x", payload, 1, id);
    await waitFor("event", async () => ((await countRows(sql`select count(*)::int as n from event_log`)) > before ? true : undefined));
    await new Promise((r) => setTimeout(r, 800));
    expect(await countRows(sql`select count(*)::int as n from event_log where event_id = ${id}`)).toBe(1);
    expect(await countRows(sql`select count(*)::int as n from alerts where code = 'TWICE'`)).toBe(1);
  });

  it("loads a synthetic revision for the load test and serves it", async () => {
    const now = (await http<{ now: string }>(ctx, "POST", "/control/clock", { body: { advanceMs: 0 } })).body.now;
    const r = await http<{ revisionNo: number }>(ctx, "POST", "/control/synthetic-revision", { body: { count: 2000, seed: 7, publishAt: new Date(Date.parse(now) - 1000).toISOString() } });
    expect(r.status).toBe(201);
    expect(r.body.revisionNo).toBe(3);
    const hit = await lookup(1500);
    expect(hit.status).toBe(200);
    expect(hit.body.revisions).toHaveLength(1);
    expect((await lookup(1500, "1990-01-05")).status).toBe(404);
    const rebuilt = await http<{ identical: boolean }>(ctx, "POST", "/admin/rebuild", { body: {} });
    expect(rebuilt.body.identical).toBe(true);
    expect((await lookup(1999)).status).toBe(200);
  }, 120_000);
});

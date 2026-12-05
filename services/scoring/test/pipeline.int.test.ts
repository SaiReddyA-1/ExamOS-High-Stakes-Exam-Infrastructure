import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { SNAPSHOT_BUCKET, parseSnapshotLine, type SelfCheck, type ShiftId, type SnapshotEntry } from "@ph/contracts";
import { storage } from "@ph/platform";
import {
  expectedNormalised, expectedParams, expectedRaw, formatScaled, makeAnswers, makeKey, parseScaled, withinOneMicro, type KeyItem,
} from "@ph/testkit";
import { buildSnapshot } from "../src/domain/snapshot.js";
import { sheetSetHash } from "../src/domain/sheet-set.js";
import { computeEntries } from "../src/usecases/entries.js";
import {
  api, applicationConfirmed, candidateId, connectBroker, createPool, dobOf, initTestPlatform, resetScoring, shiftOf, waitFor,
} from "./helpers.js";

const SEED = 42;
const PER_SHIFT = 500;
const TOTAL = 3 * PER_SHIFT;
const HELD_BACK = 750; // an S2 sheet that arrives after intake.closed (audit J4)
const SHIFTS: ShiftId[] = ["S1", "S2", "S3"];
const MARKING = { correct: "1", wrong: "-0.25", blank: "0" };
const S1_CHANGES = [10, 20, 30, 40];

initTestPlatform();
const pool = createPool();
let broker: Awaited<ReturnType<typeof connectBroker>>;

const sheetIdOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Shift 3: every candidate answers the same, so its standard deviation is 0 (normalised = overall mean).
const answersOf = (n: number): string => (shiftOf(n, PER_SHIFT) === "S3" ? makeAnswers(SEED, candidateId(2 * PER_SHIFT + 1), "S3") : makeAnswers(SEED, candidateId(n), shiftOf(n, PER_SHIFT)));
const provisionalOf = (shift: ShiftId): KeyItem[] => makeKey(SEED, shift).items;

/** The oracle's own final key for S1: options rotated on 10 and 30, a second option on 20, question 40 dropped. */
function finalOf(shift: ShiftId): KeyItem[] {
  if (shift !== "S1") return provisionalOf(shift);
  const rotate = (o: string): string => ({ A: "B", B: "C", C: "D", D: "A" })[o] ?? "A";
  return provisionalOf(shift).map((it) => {
    const first = it.accepted[0] as string;
    if (it.questionNo === 10 || it.questionNo === 30) return { ...it, accepted: [rotate(first)] };
    if (it.questionNo === 20) return { ...it, accepted: [first, rotate(first)].sort() };
    if (it.questionNo === 40) return { ...it, dropped: true };
    return it;
  });
}

function sheetRead(n: number) {
  return {
    sheetId: sheetIdOf(n), candidateId: candidateId(n), shiftId: shiftOf(n, PER_SHIFT), answers: answersOf(n), source: "machine",
    objectKey: `sheets/${n}`, sha256: createHash("sha256").update(`sheet ${n}`).digest("hex"), readVersion: 1,
  };
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const r = await pool.query<{ n: number }>(sql, params);
  return r.rows[0]?.n ?? 0;
}

interface RevisionView { revisionNo: number; kind: string; status: string; entryCount: number; snapshot: { objectKey: string; sha256: string } }

async function draftRevision(no: number): Promise<RevisionView> {
  return waitFor(`draft revision ${no}`, async () => {
    const res = await api<RevisionView>("GET", `/admin/revisions/${no}`);
    return res.status === 200 && res.body.status === "draft" ? res.body : undefined;
  });
}

async function snapshotOf(rev: RevisionView): Promise<SnapshotEntry[]> {
  const body = await storage.getBuffer(SNAPSHOT_BUCKET, rev.snapshot.objectKey);
  expect(createHash("sha256").update(body).digest("hex")).toBe(rev.snapshot.sha256);
  return body.toString("utf8").trimEnd().split("\n").map(parseSnapshotLine);
}

beforeAll(async () => {
  broker = await connectBroker();
  await resetScoring();
});

afterAll(async () => {
  await api("POST", "/control/clock", { reset: true });
  await broker.close();
  await pool.end();
});

describe("scoring pipeline: provisional, revised key with 3 changes and 1 drop, normalisation, explanation", () => {
  it("keys are versioned data and repeats are safe", async () => {
    const items = (s: ShiftId) => provisionalOf(s).map((i) => ({ questionNo: i.questionNo, accepted: i.accepted }));
    expect((await api("PUT", "/admin/keys/S1/provisional", { items: items("S1"), marking: MARKING })).status).toBe(201);
    expect((await api("PUT", "/admin/keys/S1/provisional", { items: items("S1"), marking: MARKING })).status).toBe(200);
    expect((await api<{ error: { code: string } }>("PUT", "/admin/keys/S1/provisional", { items: items("S2") })).body.error.code).toBe("KEY_EXISTS");
    expect((await api("PUT", "/admin/keys/S2/provisional", { items: items("S2") })).status).toBe(201);
    expect((await api("PUT", "/admin/keys/S1/provisional", { items: items("S1").slice(1) })).status).toBe(400);
  });

  it("scores every sheet on the provisional keys, whether the key came before or after the sheet", async () => {
    for (let n = 1; n <= TOTAL; n++) await broker.publishEvent("application.confirmed", candidateId(n), applicationConfirmed(n));
    for (let n = 1; n <= TOTAL; n++) if (n !== HELD_BACK) await broker.publishEvent("sheet.read", candidateId(n), sheetRead(n));
    const s3 = provisionalOf("S3").map((i) => ({ questionNo: i.questionNo, accepted: i.accepted }));
    expect((await api("PUT", "/admin/keys/S3/provisional", { items: s3 })).status).toBe(201);
    await waitFor("1,499 scores at key version 1", async () =>
      (await count("select count(*)::int as n from scores where key_version = 1")) === TOTAL - 1 &&
      (await count("select count(*)::int as n from rescore_runs where status = 'completed'")) === 3 &&
      (await count("select count(*)::int as n from candidates")) === TOTAL);
  });

  it("builds provisional revision 1 with raw marks only, once for a double submit", async () => {
    const first = await api<{ runId: string; created: boolean }>("POST", "/admin/revisions", { kind: "provisional", reason: "provisional result" });
    const again = await api<{ runId: string; created: boolean }>("POST", "/admin/revisions", { kind: "provisional", reason: "provisional result" });
    expect(first.status).toBe(202);
    expect(again.body).toMatchObject({ runId: first.body.runId, created: false });
    const rev = await draftRevision(1);
    const entries = await snapshotOf(rev);
    expect(entries).toHaveLength(TOTAL - 1);
    for (const e of entries) {
      const n = Number(e.candidateId.slice(1));
      expect(e.raw, e.candidateId).toBe(formatScaled(expectedRaw(answersOf(n), provisionalOf(e.shiftId), MARKING), 2));
      expect([e.normalised, e.rank, e.normalisationVersion, e.changed, e.keyVersion]).toEqual([null, null, null, false, 1]);
    }
  });

  it("approves only with publishAt far enough ahead, and only once", async () => {
    // Business time pinned, so publishAt can be written as literals (no system clock in tests).
    expect((await api("POST", "/control/clock", { setTo: "2026-12-20T10:00:00+05:30" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1_000)); // every process polls the offset every 250 ms
    const soon = "2026-12-20T10:00:10+05:30";
    const later = "2026-12-20T11:00:00+05:30";
    expect((await api<{ error: { code: string } }>("POST", "/admin/revisions/1/approve", { publishAt: soon })).body.error.code).toBe("PUBLISH_TOO_SOON");
    expect((await api("POST", "/admin/revisions/1/approve", { publishAt: later })).status).toBe(200);
    expect((await api<{ error: { code: string } }>("POST", "/admin/revisions/1/approve", { publishAt: later })).body.error.code).toBe("ALREADY_APPROVED");
    expect(await count("select count(*)::int as n from outbox where envelope->>'type' = 'result.revision.approved'")).toBe(1);
  });

  it("publishes final keys: S1 changes 3 answers and drops 1; a stale double submit is refused", async () => {
    const final = finalOf("S1");
    const changes = S1_CHANGES.map((q) => {
      const it = final[q - 1] as KeyItem;
      return it.dropped ? { questionNo: q, dropped: true } : { questionNo: q, accepted: it.accepted };
    });
    const body = { reason: "final key after objections", final: true, baseVersion: 1, changes };
    const res = await api<{ keyVersion: number; changes: { questionNo: number }[] }>("POST", "/admin/keys/S1/revisions", body);
    expect(res.status).toBe(201);
    expect(res.body.keyVersion).toBe(2);
    expect(res.body.changes.map((c) => c.questionNo)).toEqual(S1_CHANGES);
    expect((await api<{ error: { code: string } }>("POST", "/admin/keys/S1/revisions", body)).body.error.code).toBe("KEY_VERSION_CHANGED");
    for (const s of ["S2", "S3"]) expect((await api("POST", `/admin/keys/${s}/revisions`, { reason: "final key", final: true, changes: [] })).status).toBe(201);
    expect((await api<{ error: { code: string } }>("POST", "/admin/revisions", { kind: "final", reason: "too early" })).body.error.code).toBe("FINAL_NOT_READY");
  });

  it("waits (does not fail) while a sheet the closed intake promised has not arrived", async () => {
    for (const shift of SHIFTS) {
      const ids = Array.from({ length: PER_SHIFT }, (_, i) => sheetIdOf(SHIFTS.indexOf(shift) * PER_SHIFT + i + 1));
      await broker.publishEvent("intake.closed", shift, { shiftId: shift, scoreableSheets: PER_SHIFT, sheetSetHash: sheetSetHash(ids) });
    }
    await waitFor("normalise waiting", async () => {
      const res = await api<{ items: { trigger: string; steps: { step: string; status: string; error: string | null }[] }[] }>("GET", "/admin/pipeline");
      const run = res.body.items.find((r) => r.trigger.startsWith("final keys"));
      const step = run?.steps.find((s) => s.step === "normalise");
      return step?.status === "pending" && (step.error ?? "").includes("S2: 499 responses");
    });
    expect((await api("GET", "/admin/revisions/2")).status).toBe(404);
    await broker.publishEvent("sheet.read", candidateId(HELD_BACK), sheetRead(HELD_BACK));
  });

  it("final revision 2: every mark equals the oracle, every entry has provenance, S1 entries explain 4 questions", async () => {
    const rev = await draftRevision(2);
    expect(rev.kind).toBe("final");
    const entries = await snapshotOf(rev);
    expect(entries).toHaveLength(TOTAL);
    const rawOf = (e: SnapshotEntry): bigint => expectedRaw(answersOf(Number(e.candidateId.slice(1))), finalOf(e.shiftId), MARKING);
    for (const e of entries) expect(e.raw, e.candidateId).toBe(formatScaled(rawOf(e), 2));

    const version = entries[0]?.normalisationVersion as number;
    const stored = (await api<{ overall: { mean: string; sd: string }; shifts: Record<string, { mean: string; sd: string; n: number }> }>("GET", `/admin/normalisation/versions/${version}`)).body;
    const byShift: Partial<Record<ShiftId, bigint[]>> = {};
    for (const e of entries) (byShift[e.shiftId] ??= []).push(rawOf(e));
    const oracle = expectedParams(byShift);
    expect(withinOneMicro(oracle.overall.meanMicro, stored.overall.mean) && withinOneMicro(oracle.overall.sdMicro, stored.overall.sd)).toBe(true);
    for (const s of SHIFTS) {
      const o = oracle.shifts[s];
      expect(o && withinOneMicro(o.meanMicro, stored.shifts[s]?.mean ?? "x") && withinOneMicro(o.sdMicro, stored.shifts[s]?.sd ?? "x"), s).toBe(true);
      expect(stored.shifts[s]?.n).toBe(PER_SHIFT);
    }
    expect(stored.shifts.S3?.sd).toBe("0.000000");

    const overall = { meanMicro: parseScaled(stored.overall.mean, 6), sdMicro: parseScaled(stored.overall.sd, 6) };
    for (const e of entries) {
      const p = stored.shifts[e.shiftId] as { mean: string; sd: string };
      const shiftParams = { meanMicro: parseScaled(p.mean, 6), sdMicro: parseScaled(p.sd, 6) };
      expect(e.normalised, e.candidateId).toBe(formatScaled(expectedNormalised(rawOf(e), shiftParams, overall), 2));
      expect(e.sheetId).toBe(sheetIdOf(Number(e.candidateId.slice(1))));
      expect([e.keyVersion, e.normalisationVersion, e.imageSha256.length]).toEqual([2, version, 64]);
    }

    // Rank: an independent sort by the contract's rule.
    const order = [...entries].sort((a, b) =>
      Number(parseScaled(b.normalised as string, 2) - parseScaled(a.normalised as string, 2)) || a.wrong - b.wrong ||
      (dobOf(Number(a.candidateId.slice(1))) < dobOf(Number(b.candidateId.slice(1))) ? -1 : dobOf(Number(a.candidateId.slice(1))) > dobOf(Number(b.candidateId.slice(1))) ? 1 : 0) ||
      (a.candidateId < b.candidateId ? -1 : 1));
    expect(order.map((e) => e.rank)).toEqual(order.map((_, i) => i + 1));

    for (const e of entries) {
      expect(e.changed, e.candidateId).toBe(true);
      if (Number(e.candidateId.slice(1)) === HELD_BACK) {
        // not in revision 1: a first published mark, with null "before" values and a note
        expect(e.explanation).toMatchObject({ previousRevision: 1, rawBefore: null, normalisedBefore: null, rawAfter: e.raw, normalisedAfter: e.normalised, questions: [] });
        expect(e.explanation?.normalisationNote).toContain("First published mark");
        continue;
      }
      expect(e.explanation?.previousRevision).toBe(1);
      expect(e.explanation?.normalisedBefore).toBeNull();
      expect(e.explanation?.normalisedAfter).toBe(e.normalised);
      expect(e.explanation?.normalisationNote).toContain(`shift ${e.shiftId} mean`);
      expect(e.explanation?.questions.map((q) => q.questionNo), e.candidateId).toEqual(e.shiftId === "S1" ? S1_CHANGES : []);
    }
    const one = entries.find((e) => e.shiftId === "S1" && e.explanation);
    const marks = (await api<{ explanation: unknown; raw: string }>("GET", `/admin/candidates/${one?.candidateId}/marks`)).body;
    expect(marks.raw).toBe(one?.raw);
    expect(marks.explanation).toEqual(one?.explanation);
  });

  it("exports exactly one score per sheet per key version", async () => {
    const all: { sheetId: string; keyVersion: number }[] = [];
    let cursor: string | null = null;
    do {
      const q: string = `/admin/scores?limit=700${cursor ? `&cursor=${cursor}` : ""}`;
      const page = (await api<{ items: { sheetId: string; keyVersion: number }[]; nextCursor: string | null }>("GET", q)).body;
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    // S1 has versions 1 and 2, S2 and S3 too (final with no changes is still a new version).
    expect(all).toHaveLength(2 * TOTAL);
    expect(new Set(all.map((s) => `${s.sheetId}:${s.keyVersion}`)).size).toBe(2 * TOTAL);
  });

  it("a redelivered done chunk changes nothing", async () => {
    const run = (await pool.query<{ run_id: string; done_chunks: number }>(
      "select run_id, done_chunks from rescore_runs where shift_id = 'S1' and key_version = 2")).rows[0];
    expect(run).toBeDefined();
    await broker.publishJob({ kind: "rescore_chunk", runId: run?.run_id, chunkNo: 0 });
    await new Promise((r) => setTimeout(r, 3_000));
    expect(await count("select done_chunks as n from rescore_runs where run_id = $1", [run?.run_id])).toBe(run?.done_chunks);
    expect(await count("select count(*)::int as n from outbox where envelope->>'type' = 'rescore.completed' and envelope->'payload'->>'runId' = $1", [run?.run_id])).toBe(1);
  });

  it("rebuilding revision 2 from the database gives the same snapshot bytes (deterministic build)", async () => {
    const rev = (await api<RevisionView & { keyVersions: Record<string, number>; normalisationVersion: number }>("GET", "/admin/revisions/2")).body;
    const entries = await computeEntries(drizzle(pool), { revisionNo: 2, kind: "final", keyVersions: rev.keyVersions, normalisationVersion: rev.normalisationVersion, baseRevision: 1 });
    expect(buildSnapshot(entries).sha256).toBe(rev.snapshot.sha256);
  });

  it("a candidate token gets 403 or 404 on every scoring route that returns marks", async () => {
    const me = candidateId(1);
    const routes: [string, string, unknown?][] = [
      ["GET", "/admin/scores"], ["GET", `/admin/candidates/${me}/marks`], ["GET", "/admin/revisions"], ["GET", "/admin/revisions/2"],
      ["GET", "/admin/normalisation/versions/1"], ["GET", "/admin/pipeline"], ["POST", "/admin/revisions/2/approve", { publishAt: "2030-01-01T00:00:00Z" }],
      ["POST", "/admin/revisions", { kind: "final", reason: "x" }], ["GET", "/ops/invariants"],
    ];
    for (const [method, path, body] of routes) {
      const res = await api(method, path, body, "candidate", me);
      expect([403, 404], `${method} ${path}`).toContain(res.status);
    }
    expect((await api("GET", "/admin/scores", undefined, null)).status).toBe(401);
  });

  it("self-checks pass with real counts", async () => {
    const checks = (await api<SelfCheck[]>("GET", "/ops/invariants")).body;
    for (const c of checks) {
      expect(c.ok, `${c.id} ${c.name}: ${JSON.stringify(c.sample)}`).toBe(true);
      expect(c.checked, `${c.id} ${c.name}`).toBeGreaterThan(0);
    }
    expect(new Set(checks.map((c) => c.id))).toEqual(new Set(["INV4", "INV5", "INV7"]));
  });
});


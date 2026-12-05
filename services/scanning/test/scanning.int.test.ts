import { createHash, randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeSheet } from "@ph/contracts";
import { buildBusDeps, createDb, initPlatform, loadConfig, storage } from "@ph/platform";
import { makeAnswers } from "@ph/testkit";
import { sql } from "drizzle-orm";
import { scanningChecks } from "../src/invariants.js";
import { BUCKET, loadScanningConfig } from "../src/config.js";
import { sheetSetHash } from "../src/domain/manifest.js";
import { ingestSheet } from "../src/usecases/ingest-sheet.js";

// Needs: node tools/scripts/stack.mjs --slot 4 run scanning api, run scanning worker, run simulators hub.
const scanning = process.env["SCANNING_URL"] ?? "";
const hub = process.env["SIM_HUB_URL"] ?? "";
const config = loadConfig();
initPlatform(config);
const { pool, db } = createDb(config.DATABASE_URL as string);
buildBusDeps(config, pool, db);
const HUB_KEY = "dev-only-hub-key";
const CENTRE_KEY = "dev-only-centre-key";
const token = (role: string): string => jwt.sign({ sub: `${role}-1`, role }, config.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

interface Reply {
  status: number;
  headers: Headers;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function call(method: string, base: string, path: string, opts: { role?: string; key?: string; json?: unknown; raw?: Buffer } = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (opts.role) headers["authorization"] = `Bearer ${token(opts.role)}`;
  if (opts.key) headers["x-api-key"] = opts.key;
  const init: RequestInit = { method, headers };
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.json);
  }
  if (opts.raw) {
    headers["content-type"] = "application/octet-stream";
    init.body = new Uint8Array(opts.raw);
  }
  const res = await fetch(`${base}${path}`, init);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text === "" ? null : JSON.parse(text) };
}

const controller = (method: string, path: string, json?: unknown): Promise<Reply> => call(method, scanning, path, { role: "controller", json });
const hubCall = (method: string, path: string, json?: unknown): Promise<Reply> => call(method, hub, path, { json });

async function waitFor<T>(what: string, probe: () => Promise<T | undefined | false>, timeoutMs = 30_000): Promise<T> {
  for (let waited = 0; ; waited += 150) {
    const got = await probe();
    if (got) return got;
    if (waited > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}

const num = async (query: string, params: unknown[] = []): Promise<number> => Number((await pool.query(query, params)).rows[0]?.n ?? 0);
const cid = (n: number): string => `C${String(n).padStart(7, "0")}`;
const ids = (from: number, count: number): string[] => Array.from({ length: count }, (_, i) => cid(from + i));
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const eventCount = (type: string, candidates: string[]): Promise<number> =>
  num(`select count(*)::int n from outbox where envelope->>'type' = $1 and envelope->'payload'->>'candidateId' = any($2)`, [type, candidates]);
const unread = (): Promise<number> => num(`select count(*)::int n from sheets where status = 'stored'`);

async function present(candidates: string[], shiftId = "S1", recordedAt = "2026-12-20T08:00:00+05:30"): Promise<Reply> {
  return call("POST", scanning, "/centres/CE1/attendance", {
    key: CENTRE_KEY, json: { records: candidates.map((candidateId) => ({ candidateId, shiftId, status: "present", recordedAt })) },
  });
}

function sheetFor(candidateId: string, seed = 1, shiftId: "S1" | "S2" | "S3" = "S1"): Buffer {
  return encodeSheet({ candidateId, shiftId, marks: makeAnswers(seed, candidateId, shiftId), lowConfidence: [], paddingBytes: 512 });
}

async function createBatch(hubId: string, batchRef: string, files: Buffer[], shiftId = "S1"): Promise<Reply> {
  const manifest = files.map((b, i) => ({ sheetRef: `${batchRef}-${i}`, sha256: sha(b), size: b.length }));
  return call("POST", scanning, "/hub/batches", { key: HUB_KEY, json: { hubId, batchRef, shiftId, manifest } });
}

const put = (batchId: string, sheetRef: string, bytes: Buffer): Promise<Reply> =>
  call("PUT", scanning, `/hub/batches/${batchId}/sheets/${sheetRef}`, { key: HUB_KEY, raw: bytes });

async function objectSha(key: string): Promise<string> {
  return sha(await storage.getBuffer(BUCKET, key));
}

beforeAll(async () => {
  expect((await controller("POST", "/control/reset")).status).toBe(200);
  await hubCall("POST", "/control/reset");
  await storage.ensureBucket(BUCKET);
});

afterAll(async () => {
  await pool.end();
});

describe("scenario 7: break, resume, duplicate", () => {
  it("breaks at 40 percent, resumes, and stores exactly the manifest, one sheet.read per candidate", async () => {
    const candidates = ids(1000, 50);
    await present(candidates);
    const body = { hubId: "HUB-A", batchRef: "A1", shiftId: "S1", candidateIds: candidates, seed: 7, breakAfter: 0.4, truncateOne: true, concurrency: 4 };
    const first = (await hubCall("POST", "/control/hub/upload", body)).body;
    expect(first).toMatchObject({ broken: true, status: "open", stored: 19, truncated: 1 });
    expect(first.missing).toHaveLength(31);
    const resumed = (await hubCall("POST", "/control/hub/resume", { hubId: "HUB-A", batchRef: "A1" })).body;
    expect(resumed).toMatchObject({ status: "complete", stored: 50, missing: [], rejected: [] });
    await waitFor("ingest", async () => (await unread()) === 0);
    expect(await num(`select count(*)::int n from sheets where candidate_id = any($1)`, [candidates])).toBe(50);
    expect(await num(`select count(*)::int n from sheets where status = 'released' and candidate_id = any($1)`, [candidates])).toBe(50);
    expect(await eventCount("sheet.read", candidates)).toBe(50);
    const ledger = (await hubCall("GET", "/control/ledger")).body.items;
    expect(ledger.filter((l: { outcome: string }) => l.outcome === "declared")).toHaveLength(50);
    expect(ledger.some((l: { outcome: string; httpStatus: number }) => l.outcome === "truncated" && l.httpStatus === 422)).toBe(true);
  });

  it("takes the same batch twice at the same time without a duplicate sheet or a second sheet.read", async () => {
    const candidates = ids(2000, 40);
    await present(candidates);
    const body = { hubId: "HUB-B", batchRef: "B1", shiftId: "S1", candidateIds: candidates, seed: 9, concurrency: 8 };
    const [x, y] = await Promise.all([hubCall("POST", "/control/hub/upload", body), hubCall("POST", "/control/hub/upload", body)]);
    expect(x.body.batchId).toBe(y.body.batchId);
    expect(y.body).toMatchObject({ status: "complete", stored: 40, missing: [] });
    await waitFor("ingest", async () => (await unread()) === 0);
    expect(await num(`select count(*)::int n from sheets where candidate_id = any($1)`, [candidates])).toBe(40);
    expect(await num(`select count(distinct sha256)::int n from sheets where candidate_id = any($1)`, [candidates])).toBe(40);
    expect(await eventCount("sheet.read", candidates)).toBe(40);
    expect(await num(`select count(*)::int n from outbox where envelope->>'type' = 'sheet.received' and envelope->'payload'->>'batchId' = $1`, [x.body.batchId])).toBe(40);
    const again = await hubCall("POST", "/control/hub/upload", body);
    expect(again.body).toMatchObject({ status: "complete", sent: 0 });
  });
});

describe("upload safety", () => {
  it("never lets a bad body replace a stored sheet", async () => {
    // A random candidate, so no earlier run left this image in the slot bucket.
    const file = sheetFor(cid(3_000_000 + randomInt(900_000)));
    const created = await createBatch("HUB-C", "C1", [file]);
    expect(created.status).toBe(201);
    const batchId = created.body.batchId as string;
    expect((await put(batchId, "C1-0", file.subarray(0, 100))).status).toBe(422);
    expect(await storage.exists(BUCKET, `sheets/${sha(file)}`)).toBe(false);
    expect((await call("GET", scanning, `/hub/batches/${batchId}`, { key: HUB_KEY })).body.missing).toEqual(["C1-0"]);
    expect((await put(batchId, "C1-0", file)).status).toBe(201);
    expect(await objectSha(`sheets/${sha(file)}`)).toBe(sha(file));
    expect((await put(batchId, "C1-0", file)).status).toBe(200);

    // The same bytes announced by another batch, then sent truncated: refused, stored object intact.
    const other = await createBatch("HUB-C", "C2", [file]);
    expect((await put(other.body.batchId, "C2-0", file.subarray(0, 100))).status).toBe(422);
    expect(await objectSha(`sheets/${sha(file)}`)).toBe(sha(file));
    expect((await put(other.body.batchId, "C2-0", file)).status).toBe(201);
    expect(await num(`select count(*)::int n from sheets where sha256 = $1`, [sha(file)])).toBe(1);
    expect((await call("GET", scanning, `/hub/batches/${other.body.batchId}`, { key: HUB_KEY })).body.status).toBe("complete");
  });

  it("refuses a body larger than the manifest size before storing anything", async () => {
    const file = sheetFor(cid(3_000_000 + randomInt(900_000)));
    const created = await createBatch("HUB-C", "C3", [file]);
    const res = await put(created.body.batchId, "C3-0", Buffer.concat([file, Buffer.alloc(50)]));
    expect(res.status).toBe(413);
    expect(await storage.exists(BUCKET, `sheets/${sha(file)}`)).toBe(false);
  });

  it("answers the same manifest with the same batch and a different one with 409", async () => {
    const files = [sheetFor(cid(3003)), sheetFor(cid(3004))];
    const first = await createBatch("HUB-D", "D1", files);
    const second = await createBatch("HUB-D", "D1", files);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.batchId).toBe(first.body.batchId);
    const changed = await createBatch("HUB-D", "D1", [files[0] as Buffer, sheetFor(cid(3004), 2)]);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe("MANIFEST_MISMATCH");
  });

  it("needs the hub key, and a batch id that is not a uuid is a 404", async () => {
    expect((await call("POST", scanning, "/hub/batches", { json: {} })).status).toBe(401);
    expect((await call("GET", scanning, "/hub/batches/not-a-uuid", { key: HUB_KEY })).status).toBe(404);
  });
});

describe("unreadable and corrupt sheets", () => {
  it("quarantines corrupt files at the head of a batch and processes the rest", async () => {
    const candidates = ids(4000, 30);
    await present(candidates);
    const body = { hubId: "HUB-E", batchRef: "E1", shiftId: "S1", candidateIds: candidates, seed: 3, corruptFirst: 3 };
    const summary = (await hubCall("POST", "/control/hub/upload", body)).body;
    expect(summary.status).toBe("complete");
    await waitFor("ingest", async () => (await unread()) === 0);
    expect(await num(`select count(*)::int n from sheets where status = 'quarantined'`)).toBe(3);
    expect(await eventCount("sheet.read", candidates)).toBe(27);
    const view = (await call("GET", scanning, `/hub/batches/${summary.batchId}`, { key: HUB_KEY })).body;
    expect(view.rejected).toHaveLength(3);
    expect(view.rejected[0].reason).toBe("corrupt");
    expect(await num(`select count(*)::int n from outbox where envelope->>'type' = 'ops.alert' and envelope->'payload'->>'code' = 'SHEET_QUARANTINED'`)).toBe(3);
    expect(await num(`select count(*)::int n from outbox where envelope->>'type' = 'sheet.quarantined'`)).toBe(3);
  });

  it("sends unreadable sheets to review, and a keyed answer gives reading 2 from a person", async () => {
    const candidates = ids(5000, 20);
    await present(candidates);
    const body = { hubId: "HUB-F", batchRef: "F1", shiftId: "S1", candidateIds: candidates, seed: 5, unreadablePercent: 25 };
    await hubCall("POST", "/control/hub/upload", body);
    await waitFor("ingest", async () => (await unread()) === 0);
    const queue = (await call("GET", scanning, "/review/queue", { role: "reviewer" })).body.items as { sheetId: string; candidateId: string }[];
    const mine = queue.filter((q) => candidates.includes(q.candidateId));
    expect(mine.length).toBeGreaterThan(0);
    const readCount = await eventCount("sheet.read", candidates);
    expect(readCount + mine.length).toBe(20);
    const keyed = await call("POST", scanning, `/review/sheets/${mine[0]?.sheetId}/resolve`, { role: "reviewer", json: { answers: makeAnswers(5, mine[0]?.candidateId as string, "S1") } });
    expect(keyed.status).toBe(200);
    expect(await eventCount("sheet.read", [mine[0]?.candidateId as string])).toBe(1);
    expect(await num(`select read_version::int n from readings where sheet_id = $1 and source = 'manual'`, [mine[0]?.sheetId])).toBe(2);
    const twice = await call("POST", scanning, `/review/sheets/${mine[0]?.sheetId}/resolve`, { role: "reviewer", json: { void: true, reason: "again" } });
    expect(twice.status).toBe(409);
    if (mine[1]) {
      const voided = await call("POST", scanning, `/review/sheets/${mine[1].sheetId}/resolve`, { role: "reviewer", json: { void: true, reason: "blank sheet" } });
      expect(voided.status).toBe(200);
      expect(await eventCount("sheet.read", [mine[1].candidateId])).toBe(0);
    }
  });

  it("goes to review as a conflict when a candidate has a second, different sheet", async () => {
    const candidate = cid(6000);
    await present([candidate]);
    const a = sheetFor(candidate, 1);
    const b = sheetFor(candidate, 2);
    const created = await createBatch("HUB-G", "G1", [a, b]);
    await put(created.body.batchId, "G1-0", a);
    await waitFor("first read", async () => (await eventCount("sheet.read", [candidate])) === 1);
    await put(created.body.batchId, "G1-1", b);
    await waitFor("ingest", async () => (await unread()) === 0);
    expect(await num(`select count(*)::int n from sheets where candidate_id = $1 and status = 'released'`, [candidate])).toBe(1);
    expect(await num(`select count(*)::int n from review_items where reason = 'conflict' and status = 'open'`)).toBe(1);
    expect(await eventCount("sheet.read", [candidate])).toBe(1);
  });
});

describe("attendance and intake", () => {
  it("keeps the latest device time whatever the arrival order, and releases a waiting sheet once", async () => {
    const [p, q] = [cid(7000), cid(7001)];
    const created = await createBatch("HUB-H", "H1", [sheetFor(p), sheetFor(q)]);
    await put(created.body.batchId, "H1-0", sheetFor(p));
    await put(created.body.batchId, "H1-1", sheetFor(q));
    await waitFor("ingest", async () => (await unread()) === 0);
    expect(await num(`select count(*)::int n from sheets where status = 'awaiting_attendance' and candidate_id = any($1)`, [[p, q]])).toBe(2);
    const rec = (candidateId: string, status: string, recordedAt: string) => ({ candidateId, shiftId: "S1", status, recordedAt });
    const post = (records: unknown[]) => call("POST", scanning, "/centres/CE2/attendance", { key: CENTRE_KEY, json: { records } });
    expect((await post([rec(p, "present", "2026-12-20T09:00:00+05:30"), rec(p, "present", "2026-12-20T09:00:00+05:30")])).body).toMatchObject({ applied: 1 });
    expect(await eventCount("sheet.read", [p])).toBe(1);
    const late = await post([rec(p, "present", "2026-12-20T08:00:00+05:30")]);
    expect(late.body).toMatchObject({ applied: 0, ignored: 1 });
    expect(await eventCount("sheet.read", [p])).toBe(1);
    // an older "present" arriving after a newer "absent" changes nothing
    await post([rec(q, "absent", "2026-12-20T10:00:00+05:30")]);
    await post([rec(q, "present", "2026-12-20T09:30:00+05:30")]);
    expect(await num(`select count(*)::int n from sheets where status = 'flagged_absent' and candidate_id = $1`, [q])).toBe(1);
    expect(await eventCount("sheet.read", [q])).toBe(0);
  });

  it("closes intake only when nothing is open, once, with the hash of the released sheet ids", async () => {
    const candidates = ids(8000, 10);
    await hubCall("POST", "/control/hub/upload", { hubId: "HUB-I", batchRef: "I1", shiftId: "S2", candidateIds: candidates, seed: 4 });
    await waitFor("ingest", async () => (await unread()) === 0);
    const blocked = await controller("POST", "/admin/intake/S2/close");
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.blockers).toHaveLength(10);
    expect(blocked.body.error.blockers[0].kind).toBe("awaiting_attendance");
    await present(candidates, "S2");
    const closed = await controller("POST", "/admin/intake/S2/close");
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ status: "closed", scoreable: 10 });
    const released = (await pool.query(`select sheet_id from sheets where status = 'released' and shift_id = 'S2'`)).rows.map((r) => r.sheet_id as string);
    expect(closed.body.sheetSetHash).toBe(sheetSetHash(released));
    expect((await controller("POST", "/admin/intake/S2/close")).status).toBe(200);
    const events = (await pool.query(`select envelope from outbox where envelope->>'type' = 'intake.closed'`)).rows;
    expect(events).toHaveLength(1);
    expect(events[0].envelope.payload).toEqual({ shiftId: "S2", scoreableSheets: 10, sheetSetHash: closed.body.sheetSetHash });
    // a new sheet for the closed shift is refused and an alert is raised
    const late = sheetFor(cid(8100), 1, "S2");
    const batch = await createBatch("HUB-I", "I2", [late], "S2");
    const refused = await put(batch.body.batchId, "I2-0", late);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("INTAKE_CLOSED");
    expect(await num(`select count(*)::int n from outbox where envelope->'payload'->>'code' = 'SHEET_AFTER_INTAKE_CLOSED'`)).toBeGreaterThanOrEqual(1);
  });
});

describe("exports and self-checks", () => {
  it("pages sheets in sheetId order and answers INV4 and INV5 with a real count", async () => {
    const first = await controller("GET", "/admin/sheets?limit=3");
    expect(first.body.items).toHaveLength(3);
    expect(first.body.nextCursor).toBe(first.body.items[2].sheetId);
    const second = await controller("GET", `/admin/sheets?limit=3&cursor=${first.body.nextCursor}`);
    expect(second.body.items[0].sheetId > first.body.items[2].sheetId).toBe(true);
    const batches = await controller("GET", "/admin/batches");
    const manifest = await controller("GET", `/admin/manifest?batchId=${batches.body.items[0].batchId}`);
    expect(manifest.body.items.length).toBeGreaterThan(0);
    const checks = (await controller("GET", "/ops/invariants")).body as { id: string; ok: boolean; checked: number }[];
    for (const id of ["INV4", "INV5"]) {
      const c = checks.find((x) => x.id === id);
      expect(c?.ok).toBe(true);
      expect(c?.checked).toBeGreaterThan(0);
    }
  });

  it("can fail: a candidate with two scoreable sheets is reported", async () => {
    // Inside a transaction that is rolled back, so nothing is left behind and the real index stays.
    const sentinel = new Error("rollback");
    let result: { id: string; ok: boolean }[] = [];
    await db.transaction(async (tx) => {
      await tx.execute(sql`drop index uq_sheets_candidate_scoreable`);
      await tx.execute(sql`update sheets set candidate_id = (select candidate_id from sheets where status = 'released' limit 1)
        where sheet_id = (select sheet_id from sheets where status = 'released' offset 1 limit 1)`);
      result = await scanningChecks(tx as unknown as typeof db);
      throw sentinel;
    }).catch((err: unknown) => {
      if (err !== sentinel) throw err;
    });
    expect(result.find((c) => c.id === "INV4")?.ok).toBe(false);
  });
});

describe("redelivery", () => {
  it("gives one reading and one sheet.read when the job runs again after a crash before the commit", async () => {
    await hubCall("POST", "/control/reset");
    const candidate = cid(9000);
    await present([candidate]);
    const file = sheetFor(candidate);
    const batch = await createBatch("HUB-J", "J1", [file]);
    await put(batch.body.batchId, "J1-0", file);
    await waitFor("ingest", async () => (await unread()) === 0);
    const sheetId = (await pool.query(`select sheet_id from sheets where candidate_id = $1`, [candidate])).rows[0]?.sheet_id as string;
    const deps = {
      db, cfg: loadScanningConfig(),
      crashPoint: async (name: string): Promise<void> => {
        if (name === "ingest.after_store") throw new Error("simulated crash");
      },
    };
    // Put the sheet back to "stored", crash before the commit, then run the job twice for real.
    await pool.query(`delete from outbox where envelope->>'type' = 'sheet.read' and envelope->'payload'->>'candidateId' = $1`, [candidate]);
    await pool.query(`delete from readings where sheet_id = $1`, [sheetId]);
    await pool.query(`update sheets set status = 'stored', read_version = 0 where sheet_id = $1`, [sheetId]);
    await expect(ingestSheet(deps, sheetId)).rejects.toThrow("simulated crash");
    expect(await num(`select count(*)::int n from readings where sheet_id = $1`, [sheetId])).toBe(0);
    const live = { ...deps, crashPoint: async (): Promise<void> => undefined };
    await ingestSheet(live, sheetId);
    await ingestSheet(live, sheetId);
    expect(await num(`select count(*)::int n from readings where sheet_id = $1`, [sheetId])).toBe(1);
    expect(await eventCount("sheet.read", [candidate])).toBe(1);
  });
});

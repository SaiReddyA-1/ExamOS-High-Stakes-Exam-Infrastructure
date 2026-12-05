import type { ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeAnswers, makeKey } from "@ph/testkit";
import { api, candidateId, connectBroker, createPool, initTestPlatform, jobConsumers, resetScoring, spawnWorker, waitFor } from "./helpers.js";

const SHEETS = 5_000; // 10 chunks of 500
const CRASH_SERVICE = "scoring-worker-crash";

initTestPlatform();
const pool = createPool();
let broker: Awaited<ReturnType<typeof connectBroker>>;
const children: ChildProcess[] = [];

async function count(sql: string, params: unknown[] = []): Promise<number> {
  return (await pool.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0;
}

const exited = (child: ChildProcess): Promise<NodeJS.Signals | number | null> =>
  new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(child.signalCode ?? child.exitCode) : child.once("exit", (code, signal) => resolve(signal ?? code))));

beforeAll(async () => {
  broker = await connectBroker();
  await resetScoring();
});

afterAll(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill();
  await broker.close();
  await pool.end();
});

describe("a worker killed inside a rescore chunk transaction", () => {
  it("leaves scores = sheets, none duplicated, counters exact and one rescore.completed", async () => {
    for (let n = 1; n <= SHEETS; n++) {
      await broker.publishEvent("sheet.read", candidateId(n), {
        sheetId: `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`, candidateId: candidateId(n), shiftId: "S1",
        answers: makeAnswers(7, candidateId(n), "S1"), source: "machine", objectKey: `sheets/${n}`, sha256: "b".repeat(64), readVersion: 1,
      });
    }
    await waitFor("5,000 responses", async () => (await count("select count(*)::int as n from responses")) === SHEETS);

    // This worker dies (SIGKILL) at its first visit of the crash point, after inserting a chunk's scores and before commit.
    expect((await api("PUT", "/control/faults", { crashPoint: "scoring.mid_chunk", afterJobs: 0, service: CRASH_SERVICE })).status).toBe(200);
    const before = await jobConsumers();
    const doomed = spawnWorker({ SERVICE_NAME: CRASH_SERVICE });
    children.push(doomed);
    // Wait until its consumer is on the queue, so RabbitMQ deals it a share of the chunks.
    await waitFor("the doomed worker consuming", async () => (await jobConsumers()) > before, 120_000, 1_000);

    const items = makeKey(7, "S1").items.map((i) => ({ questionNo: i.questionNo, accepted: i.accepted }));
    expect((await api("PUT", "/admin/keys/S1/provisional", { items })).status).toBe(201);
    const signal = await Promise.race([exited(doomed), new Promise((r) => setTimeout(() => r("still running after 120 s"), 120_000))]);
    // SIGKILL on Linux; Windows reports a killed process as exit code 1. Either way it is gone, not still running.
    expect(["SIGKILL", 1]).toContain(signal);

    // A healthy worker finishes the run (host workers may help; this one makes the test self-contained).
    children.push(spawnWorker({ SERVICE_NAME: "scoring-worker" }));
    await waitFor("run completed", async () => (await count("select count(*)::int as n from rescore_runs where status = 'completed'")) === 1);

    expect(await count("select count(*)::int as n from scores where key_version = 1")).toBe(SHEETS);
    expect(await count("select count(distinct sheet_id)::int as n from scores where key_version = 1")).toBe(SHEETS);
    expect(await count("select done_chunks as n from rescore_runs")).toBe(10);
    expect(await count("select count(*)::int as n from rescore_chunks where status = 'done'")).toBe(10);
    expect(await count("select count(*)::int as n from rescore_chunks where attempts > 1")).toBeGreaterThanOrEqual(1);
    expect(await count("select count(*)::int as n from outbox where envelope->>'type' = 'rescore.completed'")).toBe(1);
  });

  it("the sweeper re-enqueues only lost work: an old chunk with no message, never a fresh one", async () => {
    // A second run on a new key version, with two chunks written by hand and no job on the queue for either.
    await pool.query(`insert into answer_keys (shift_id, version, key_id, kind, reason, marking, changes, published_at)
      select shift_id, 2, gen_random_uuid(), 'provisional', 'hand-made', marking, '[]', published_at from answer_keys where version = 1`);
    await pool.query(`insert into answer_key_items (shift_id, version, question_no, accepted, dropped)
      select shift_id, 2, question_no, accepted, dropped from answer_key_items where version = 1`);
    const runId = "20000000-0000-4000-8000-000000000001";
    await pool.query(`insert into rescore_runs (run_id, shift_id, key_version, total_chunks, status) values ($1, 'S1', 2, 2, 'running')`, [runId]);
    const bounds = (await pool.query<{ lo: string; hi: string }>(`select min(sheet_id collate "C") as lo, max(sheet_id collate "C") as hi from responses`)).rows[0];
    await pool.query(`insert into rescore_chunks (run_id, chunk_no, from_sheet, to_sheet, sheet_count, enqueued_at) values
      ($1, 0, $2, $3, 5000, now() - interval '10 minutes'), ($1, 1, 'zzzz', 'zzzz', 0, now())`, [runId, bounds?.lo, bounds?.hi]);
    await waitFor("lost chunk recovered", async () =>
      (await count("select count(*)::int as n from rescore_chunks where run_id = $1 and chunk_no = 0 and status = 'done'", [runId])) === 1, 120_000);
    expect(await count("select count(*)::int as n from scores where key_version = 2")).toBe(SHEETS);
    // The fresh chunk is younger than CHUNK_STALE_MS: still pending, never taken.
    expect(await count("select attempts as n from rescore_chunks where run_id = $1 and chunk_no = 1 and status = 'pending'", [runId])).toBe(0);
  });
});

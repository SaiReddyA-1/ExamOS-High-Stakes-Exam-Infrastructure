import type { ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeAnswers, makeKey } from "@ph/testkit";
import { api, candidateId, connectBroker, createPool, initTestPlatform, resetScoring, spawnWorker, waitFor } from "./helpers.js";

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
    const doomed = spawnWorker({ SERVICE_NAME: CRASH_SERVICE });
    children.push(doomed);
    await new Promise((r) => setTimeout(r, 6_000)); // let it connect and start consuming

    const items = makeKey(7, "S1").items.map((i) => ({ questionNo: i.questionNo, accepted: i.accepted }));
    expect((await api("PUT", "/admin/keys/S1/provisional", { items })).status).toBe(201);
    const signal = await exited(doomed);
    expect(signal).toBe("SIGKILL");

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
});

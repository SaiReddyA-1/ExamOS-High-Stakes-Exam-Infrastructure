import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, connectBroker } from "./helpers.js";
import { PUBLISH_AT, draftRevision, finalKey, pinClock, setupWorld, snapshotOf, world, type Broker } from "./fixes-world.js";

const { pool } = world();
let broker: Broker;

beforeAll(async () => {
  broker = await connectBroker();
  await setupWorld(broker, pool);
});

afterAll(async () => {
  await api("POST", "/control/clock", { reset: true });
  await broker.close();
  await pool.end();
});

const approve = (no: number) => api<{ error?: { code: string; blockers?: { gate: string }[] } }>("POST", `/admin/revisions/${no}/approve`, { publishAt: PUBLISH_AT });

describe("item 1: diff against the last approved revision, approve in order on the latest keys", () => {
  it("a draft built while nothing is approved has no previous revision to explain against", async () => {
    expect((await api("POST", "/admin/revisions", { kind: "provisional", reason: "provisional result" })).status).toBe(202);
    await draftRevision(1);
    await finalKey("S1", 1, [1]);
    await finalKey("S2", 1, []);
    await finalKey("S3", 1, []);
    const rev2 = await draftRevision(2);
    const entries = await snapshotOf(rev2);
    expect(entries).toHaveLength(6);
    // Revision 1 was never approved, so the public has seen nothing: no change to explain.
    for (const e of entries) expect([e.changed, e.explanation], e.candidateId).toEqual([false, null]);
    // A final revision: every entry normalised, versioned and ranked, on the latest final key (runner INV5).
    for (const e of entries) {
      expect(e.normalised, e.candidateId).not.toBeNull();
      expect(e.normalisationVersion, e.candidateId).not.toBeNull();
      expect(e.rank, e.candidateId).not.toBeNull();
      expect(e.keyVersion, e.candidateId).toBe(2);
    }
    expect(entries.map((e) => e.rank).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("refuses an approval built on an older key, then approves the one on the latest keys", async () => {
    await pinClock();
    const stale = await approve(1);
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe("REVISION_NOT_APPROVABLE");
    expect(stale.body.error?.blockers?.map((d) => d.gate)).toContain("key");
    expect((await approve(2)).status).toBe(200);
  });

  it("diffs a later draft against the approved revision, skips an unapproved draft, and refuses the older one", async () => {
    await finalKey("S1", 2, [2]);
    const rev3 = await draftRevision(3);
    for (const e of await snapshotOf(rev3)) {
      if (e.shiftId === "S1") expect(e.explanation?.previousRevision, e.candidateId).toBe(2);
    }
    await finalKey("S1", 3, [3]);
    const rev4 = await draftRevision(4);
    const s1 = (await snapshotOf(rev4)).filter((e) => e.shiftId === "S1");
    expect(s1.length).toBe(2);
    // Draft 3 was never approved: revision 4 explains itself against 2, what the public last saw.
    for (const e of s1) {
      expect(e.explanation?.previousRevision, e.candidateId).toBe(2);
      expect(e.explanation?.questions.map((q) => q.questionNo)).toEqual([2, 3]);
    }
    const stale = await approve(3);
    expect(stale.status).toBe(409);
    expect(stale.body.error?.blockers?.map((d) => d.gate)).toContain("key");
    expect((await approve(4)).status).toBe(200);
    const late = await approve(3);
    expect(late.status).toBe(409);
  });
});

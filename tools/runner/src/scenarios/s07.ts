// Scenario 7: a hub's upload breaks halfway, then resumes; another hub uploads the same batch
// twice (two copies at once, then once more). Afterwards scanning stored exactly the manifest,
// no image twice, one sheet per candidate, and scoring scored each sheet once. Attendance is
// posted for everyone, because a sheet reaches scoring only for a candidate marked present.
import type { ShiftId } from "@ph/testkit";
import type { Ctx, Scenario } from "../scenario.js";
import { finish } from "./lib/finish.js";
import { findBatch, hubUpload, postAttendance, publishProvisionalKeys, registerApplicants, waitBatchComplete, waitConfirmed, waitHubIdle } from "./lib/flows.js";
import type { UploadSpec } from "./lib/flows.js";

const PER_BATCH: Record<string, number> = { small: 400, medium: 2000, full: 10_000 };
// RATING H4c fallback: if concurrent duplicate batches are not supported yet, set this to
// false and the duplicate batch is sent twice one after the other.
const CONCURRENT_DUPLICATE = true;

export async function attendAll(ctx: Ctx, centreId: string, ids: readonly string[], shiftId: ShiftId): Promise<void> {
  const now = (await ctx.clock.now()).now;
  await postAttendance(ctx, centreId, ids.map((candidateId) => ({ candidateId, shiftId, status: "present" as const, recordedAt: now })));
}

export async function seedExamCandidates(ctx: Ctx, tag: string, n: number): Promise<string[]> {
  const people = await registerApplicants(ctx, tag, n, { waivedPercent: 100 });
  const ids = people.map((p) => p.candidateId);
  await ctx.quiesce();
  await waitConfirmed(ctx, ids);
  await ctx.quiesce();
  return ids;
}

export const s07: Scenario = {
  id: 7,
  title: "Upload breaks and resumes, batch twice",
  level: "minimum",
  mustHold: ["INV4"],
  async run(ctx) {
    const { expect } = ctx;
    const n = PER_BATCH[ctx.scale] ?? 400;
    const ids = await seedExamCandidates(ctx, "s07", 2 * n);
    await publishProvisionalKeys(ctx, ["S1", "S2"]);
    const a: UploadSpec = { hubId: "hub-01", batchRef: `S7-A-${ctx.seed}`, shiftId: "S1", candidateIds: ids.slice(0, n) };
    const b: UploadSpec = { hubId: "hub-02", batchRef: `S7-B-${ctx.seed}`, shiftId: "S2", candidateIds: ids.slice(n) };
    ctx.world.uploads.push({ ...a, expectComplete: true }, { ...b, expectComplete: true });

    // Hub A breaks after 40% of the batch, then resumes. The hub takes breakAfter as a fraction of the batch.
    const breakAfter = 0.4;
    await hubUpload(ctx, { ...a, breakAfter });
    await waitHubIdle(ctx);
    const broken = await findBatch(ctx, a.hubId, a.batchRef);
    expect(broken !== undefined && broken.status !== "complete" && broken.stored < n, `hub A's batch must be incomplete after the break (stored ${broken?.stored})`);
    await ctx.sims.hub.resume({ hubId: a.hubId, batchRef: a.batchRef });
    await waitHubIdle(ctx);
    await waitBatchComplete(ctx, a.hubId, a.batchRef);

    // Hub B sends the same batch twice at once, then once more.
    if (CONCURRENT_DUPLICATE) await Promise.all([hubUpload(ctx, b), hubUpload(ctx, b)]);
    else { await hubUpload(ctx, b); await waitHubIdle(ctx); await hubUpload(ctx, b); }
    await waitHubIdle(ctx);
    await hubUpload(ctx, b);
    await waitHubIdle(ctx);
    await waitBatchComplete(ctx, b.hubId, b.batchRef);

    await attendAll(ctx, "centre-s07", a.candidateIds, "S1");
    await attendAll(ctx, "centre-s07", b.candidateIds, "S2");
    // Everyone marked present must end with one released sheet and one score; INV4 counts against this list.
    for (const [spec, shiftId] of [[a, "S1"], [b, "S2"]] as const) for (const candidateId of spec.candidateIds) ctx.world.mustScore.push({ candidateId, shiftId });
    await ctx.quiesce();

    const evidence = await finish(ctx, {
      sheetsSent: 2 * n, storedAtBreak: broken?.stored ?? -1, duplicateUploadsOfB: 3,
      concurrentDuplicate: CONCURRENT_DUPLICATE ? "yes" : "no (sequential fallback)",
    });
    return { faults: [`break at ${breakAfter * 100}% of ${n} then resume`, "same batch 3 times (2 at once)"], evidence };
  },
};

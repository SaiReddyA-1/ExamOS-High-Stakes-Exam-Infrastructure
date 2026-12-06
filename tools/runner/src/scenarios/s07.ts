// Scenario 7: a hub's upload breaks halfway, then resumes; another hub uploads the same batch
// twice (two copies at once, then once more). Afterwards scanning stored exactly the manifest,
// no image twice, one sheet per candidate, and scoring scored each sheet once. Attendance is
// posted for everyone, because a sheet reaches scoring only for a candidate marked present.
import type { ShiftId } from "@ph/testkit";
import type { HubLedgerEntry } from "../invariants/ledgers.js";
import type { Ctx, Scenario } from "../scenario.js";
import { hubLedger } from "../invariants/ledgers.js";
import { finish } from "./lib/finish.js";
import { findBatch, hubUpload, postAttendance, publishProvisionalKeys, registerApplicants, registrationDrainMs, waitBatchComplete, waitConfirmed, waitHubIdle } from "./lib/flows.js";
import type { UploadSpec } from "./lib/flows.js";

const PER_BATCH: Record<string, number> = { small: 400, medium: 2000, full: 10_000 };
// RATING H4c fallback: if concurrent duplicate batches are not supported yet, set this to
// false and the duplicate batch is sent twice one after the other.
const CONCURRENT_DUPLICATE = true;

// Sends of each sheet of a batch in the hub's ledger. `overlapping` is a rough signal (two sends of a sheet
// within half the batch's send span) shown in the evidence, not asserted.
export function sendsPerSheet(ledger: readonly HubLedgerEntry[], batchRef: string): { sheets: number; minSends: number; overlapping: boolean } {
  const sent = ledger.filter((e) => e.batchRef === batchRef && e.outcome === "sent");
  const per = new Map<string, number[]>();
  for (const e of sent) per.set(e.sheetRef, [...(per.get(e.sheetRef) ?? []), Date.parse(e.at)]);
  const counts = [...per.values()].map((t) => t.length);
  const allTimes = sent.map((e) => Date.parse(e.at));
  const span = allTimes.length > 0 ? Math.max(...allTimes) - Math.min(...allTimes) : 0;
  // The first two copies were sent at once when their sends interleave: both start before the first copy finished.
  const firstTwo = [...per.values()].map((t) => [...t].sort((a, c) => a - c)).filter((t) => t.length >= 2);
  const overlapping = firstTwo.length > 0 && firstTwo.some((t) => (t[1] as number) - (t[0] as number) <= Math.max(span, 1) * 0.5);
  return { sheets: per.size, minSends: counts.length > 0 ? Math.min(...counts) : 0, overlapping };
}

export async function attendAll(ctx: Ctx, centreId: string, ids: readonly string[], shiftId: ShiftId): Promise<void> {
  const now = (await ctx.clock.now()).now;
  await postAttendance(ctx, centreId, ids.map((candidateId) => ({ candidateId, shiftId, status: "present" as const, recordedAt: now })));
}

export async function seedExamCandidates(ctx: Ctx, tag: string, n: number): Promise<string[]> {
  const people = await registerApplicants(ctx, tag, n, { waivedPercent: 100 });
  const ids = people.map((p) => p.candidateId);
  await ctx.quiesce(registrationDrainMs(n));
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

    // Hub B sends the same batch twice at once, then once more. It resends every file each time instead of only
    // what scanning reports missing, so every copy of a sheet really arrives (counted from the hub ledger below).
    const bAgain: UploadSpec = { ...b, resendAll: true };
    if (CONCURRENT_DUPLICATE) await Promise.all([hubUpload(ctx, bAgain), hubUpload(ctx, bAgain)]);
    else { await hubUpload(ctx, bAgain); await waitHubIdle(ctx); await hubUpload(ctx, bAgain); }
    await waitHubIdle(ctx);
    await hubUpload(ctx, bAgain);
    await waitHubIdle(ctx);
    await waitBatchComplete(ctx, b.hubId, b.batchRef);

    await attendAll(ctx, "centre-s07", a.candidateIds, "S1");
    await attendAll(ctx, "centre-s07", b.candidateIds, "S2");
    // Everyone marked present must end with one released sheet and one score; INV4 counts against this list.
    for (const [spec, shiftId] of [[a, "S1"], [b, "S2"]] as const) for (const candidateId of spec.candidateIds) ctx.world.mustScore.push({ candidateId, shiftId });
    await ctx.quiesce();

    // The fault is what the hub's own ledger shows, not what this script asked for.
    const sends = sendsPerSheet(await hubLedger(ctx.sims.hub), b.batchRef);
    expect(sends.sheets === n, `the hub ledger shows ${sends.sheets} sheets of ${b.batchRef}, expected ${n}`);
    expect(sends.minSends >= 3, `hub B's batch was sent fewer than 3 times (the fewest sends of any sheet: ${sends.minSends}): the duplicate upload fault did not happen`);

    const evidence = await finish(ctx, {
      sheetsSent: 2 * n, storedAtBreak: broken?.stored ?? -1, duplicateUploadsOfB: sends.minSends,
      concurrentDuplicate: CONCURRENT_DUPLICATE ? "asked" : "no (sequential fallback)", overlappingSendsInLedger: sends.overlapping ? "yes" : "no",
    });
    return { faults: [`break at ${breakAfter * 100}% of ${n} then resume`, `same batch ${sends.minSends} times (hub ledger)`], evidence };
  },
};

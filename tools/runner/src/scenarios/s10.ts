// Scenario 10: the revised key changes 3 answers and drops 1 question. Every affected sheet is
// re-scored, normalisation is recomputed, and each candidate can see why their marks changed.
// Three shifts are scored on provisional keys and published as revision 1; final keys follow
// for every shift (shift 1 changes 3 answers and drops 1, the others confirm the key), the
// pipeline rescored each shift, normalises and builds revision 2, which is approved. The
// outside checks then recompute every mark, both parameter sets and every explanation.
import { createHash } from "node:crypto";
import { OPTIONS, pick, shuffle } from "@ph/testkit";
import type { ShiftId } from "@ph/testkit";
import { scanningApi, SNAPSHOT_BUCKET, snapshotKey } from "@ph/contracts";
import { z } from "zod";
import { cachedAnswers, keyIndex, questionDeltas } from "../invariants/marks.js";
import { hasEntries, loadSnapshots } from "../invariants/snapshots.js";
import type { Ctx, Scenario } from "../scenario.js";
import { TimeoutError } from "../time.js";
import { finish } from "./lib/finish.js";
import {
  approveRevision, buildRevision, closeIntake, hubUpload, intakeView, publishProvisionalKeys, revisions, reviseKey, SHIFTS,
  waitBatchComplete, waitDraft, waitHubIdle,
} from "./lib/flows.js";
import type { KeyChangeInput } from "./lib/flows.js";
import { isoPlusMs, pool } from "./lib/util.js";
import { attendAll, seedExamCandidates } from "./s07.js";

const PER_SHIFT: Record<string, number> = { small: 500, medium: 3000, full: 10_000 };
const LEAD_MS = 61_000;    // approval needs publishAt at least 60 s ahead

type SheetRow = z.infer<typeof scanningApi.SheetExportItemSchema>;

// sha256 of the sorted scoreable sheet ids joined by newlines (TASKS.md X2, correction of 02:45).
export function sheetSetHash(sheetIds: readonly string[]): string {
  return createHash("sha256").update([...sheetIds].sort().join("\n"), "utf8").digest("hex");
}

async function sheetsOf(ctx: Ctx): Promise<SheetRow[]> {
  return z.array(scanningApi.SheetExportItemSchema).parse(await ctx.api.scanning.sheets());
}

// Experts find the key wrong where many candidates agreed on another option: the new answer
// is the most common wrong answer on the image (deterministic for a seed).
async function chooseChanges(ctx: Ctx, sheets: readonly SheetRow[]): Promise<KeyChangeInput[]> {
  const key = ctx.world.keys.find((k) => k.shiftId === "S1");
  if (!key) throw new Error("no provisional key for S1");
  const [q1, q2, q3, q4] = shuffle(ctx.rng, Array.from({ length: 150 }, (_, i) => i + 1)).slice(0, 4) as [number, number, number, number];
  const answers = (await pool(sheets.filter((s) => s.shiftId === "S1"), 16, (s) => cachedAnswers(ctx.s3, ctx.world, s.sheetId, s.sha256)))
    .flatMap((r) => (r.kind === "answers" ? [r.answers] : []));
  const change = (q: number): KeyChangeInput => {
    const right = key.items[q - 1]?.accepted[0] ?? "A";
    const counts = new Map<string, number>();
    for (const a of answers) { const x = a[q - 1] ?? "-"; if (x !== "-" && x !== right) counts.set(x, (counts.get(x) ?? 0) + 1); }
    const best = [...counts].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]?.[0];
    return { questionNo: q, accepted: [best ?? pick(ctx.rng, OPTIONS.filter((o) => o !== right))] };
  };
  return [change(q1), change(q2), change(q3), { questionNo: q4, dropped: true }];
}

async function publishAndPass(ctx: Ctx, revisionNo: number): Promise<string> {
  const now = (await ctx.clock.now()).now;
  const publishAt = isoPlusMs(now, LEAD_MS);
  await approveRevision(ctx, revisionNo, publishAt);
  await ctx.clock.advance(LEAD_MS + 60_000);
  // The bytes of the snapshot as published; INV7 compares the file with this at the end (G10).
  const bytes = await ctx.s3.get(SNAPSHOT_BUCKET, snapshotKey(revisionNo));
  if (!bytes) throw new Error(`snapshot of approved revision ${revisionNo} is not in the object store`);
  ctx.world.snapshotHashes[revisionNo] = createHash("sha256").update(bytes).digest("hex");
  return publishAt;
}

export const s10: Scenario = {
  id: 10,
  title: "Revised key: 3 changed, 1 dropped",
  level: "minimum",
  mustHold: ["INV4", "INV5", "INV7"],
  async run(ctx) {
    const { expect } = ctx;
    const n = PER_SHIFT[ctx.scale] ?? 500;
    const ids = await seedExamCandidates(ctx, "s10", 3 * n);
    await publishProvisionalKeys(ctx, SHIFTS);
    const byShift = new Map<ShiftId, string[]>(SHIFTS.map((s, i) => [s, ids.slice(i * n, (i + 1) * n)]));
    for (const [i, shiftId] of SHIFTS.entries()) {
      const spec = { hubId: `hub-1${i}`, batchRef: `S10-${shiftId}-${ctx.seed}`, shiftId, candidateIds: byShift.get(shiftId) as string[] };
      ctx.world.uploads.push({ ...spec, expectComplete: true });
      await hubUpload(ctx, spec);
      await waitHubIdle(ctx);
      await waitBatchComplete(ctx, spec.hubId, spec.batchRef);
    }
    for (const shiftId of SHIFTS) await attendAll(ctx, "centre-s10", byShift.get(shiftId) as string[], shiftId);
    await ctx.quiesce();

    // Close intake per shift and check its count and sheet set hash against the export ourselves.
    const sheets = await sheetsOf(ctx);
    for (const shiftId of SHIFTS) {
      await closeIntake(ctx, shiftId);
      const released = sheets.filter((s) => s.shiftId === shiftId && s.status === "released").map((s) => s.sheetId);
      const view = await intakeView(ctx, shiftId);
      expect.equal(released.length, n, `released sheets for ${shiftId}`);
      expect(view.status === "closed" && view.scoreable === n, `intake ${shiftId} closed with ${n} scoreable sheets (got ${view.status}, ${view.scoreable})`);
      expect.equal(view.sheetSetHash, sheetSetHash(released), `intake ${shiftId} sheet set hash equals the runner's`);
    }
    await ctx.quiesce();

    const r1 = await buildRevision(ctx, "provisional", "Provisional result on the provisional keys");
    await publishAndPass(ctx, r1);

    const changes = await chooseChanges(ctx, sheets);
    // The revisions that exist before the final keys: the pipeline can rescore, normalise and build the final
    // draft within seconds of the last key, before the quiet-wait below ends (G1, seed 1 r1), so a list taken
    // after that wait already holds the draft this scenario waits for.
    const known = new Set((await revisions(ctx)).map((r) => r.revisionNo));
    await reviseKey(ctx, "S1", changes, true, "Final key after objections: 3 answers corrected, 1 question dropped");
    await reviseKey(ctx, "S2", [], true, "Final key: provisional key confirmed");
    await reviseKey(ctx, "S3", [], true, "Final key: provisional key confirmed");
    await ctx.quiesce();

    let r2: number;
    let finalDraft = "pipeline";
    try {
      r2 = await waitDraft(ctx, "final", known, 240_000);
    } catch (err) {
      if (!(err instanceof TimeoutError)) throw err;
      finalDraft = "manual after timeout";
      // The manual build hides a broken chain (final keys, rescore, normalise, build): it counts only when
      // the degraded mode was chosen on purpose (PLAN B.4 rule 2) and written to STATUS.md.
      expect(ctx.config.allowManualFinalDraft, "no final draft came from the pipeline in 240 s; the runner built one by hand (set RUNNER_ALLOW_MANUAL_FINAL=1 only for the documented degraded mode)");
      r2 = await buildRevision(ctx, "final", "Final result on the final keys, normalised");
    }
    await publishAndPass(ctx, r2);
    await ctx.quiesce();

    // Someone in shift 1 must see all four questions explained (INV7 checks every explanation).
    const snaps = (await loadSnapshots(ctx.s3, ctx.world)).filter(hasEntries);
    const final = snaps.find((s) => s.revisionNo === r2);
    expect(final !== undefined, `snapshot of revision ${r2} must exist in the object store`);
    const four = new Set(changes.map((c) => c.questionNo));
    const fullyExplained = (final?.entries ?? []).filter((e) => e.shiftId === "S1" && e.explanation !== null
      && [...four].every((q) => e.explanation?.questions.some((x) => x.questionNo === q))).length;
    const keys = keyIndex(ctx.world.keys);
    const s1Keys = ctx.world.keys.filter((k) => k.shiftId === "S1");
    const before = s1Keys[0];
    const after = s1Keys[s1Keys.length - 1];
    let affected = 0;
    if (before && after) {
      for (const e of final?.entries.filter((x) => x.shiftId === "S1") ?? []) {
        const img = await cachedAnswers(ctx.s3, ctx.world, e.sheetId, e.imageSha256);
        if (img.kind === "answers" && questionDeltas(img.answers, before, after).size > 0) affected++;
      }
    }
    expect(keys.size === 6, `six key versions recorded (3 provisional, 3 final), got ${keys.size}`);
    expect(fullyExplained > 0, "at least one shift 1 candidate's explanation lists all 4 changed questions");
    expect.equal(final?.entries.length, 3 * n, `revision ${r2} has an entry for every candidate`);

    const evidence = await finish(ctx, {
      sheets: 3 * n, revisions: `${r1}, ${r2}`, changedQuestions: changes.map((c) => `${c.questionNo}${c.dropped ? " dropped" : ""}`).join(", "),
      affectedInShift1: affected, explainedAllFour: fullyExplained, finalDraft,
    });
    return { faults: ["key revision: 3 answers changed, 1 dropped on shift 1", `final draft: ${finalDraft}`], evidence };
  },
};

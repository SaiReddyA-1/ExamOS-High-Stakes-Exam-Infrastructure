// Scenario 4: admit card generation runs in the background; a worker is killed halfway and
// the run finishes with no gaps and no duplicates. Two faults: a crash point between the PDF
// upload and the database commit (the worker dies at the worst moment), and a real SIGKILL of
// one worker copy once 40% of the cards are done. Afterwards every seated candidate holds
// exactly one valid card, every PDF exists, and the queue never grew past the jobs plus
// prefetch (no sweeper storm).
import type { CentreInput } from "@ph/testkit";
import { uuidFrom } from "@ph/testkit";
import type { Ctx, Scenario } from "../scenario.js";
import { realNow, sleep } from "../time.js";
import { finish } from "./lib/finish.js";
import { activeAssignments, cardRun, registerApplicants, registrationDrainMs, runAllocation, seedCentres, startCardRun, waitCardRun, waitConfirmed } from "./lib/flows.js";

const CARDS: Record<string, number> = { small: 3000, medium: 10_000, full: 30_000 };
const WORKER = "admitcard-worker";
const CRASH = "admitcard.after_upload";
const RUN_DEADLINE_MS = 15 * 60_000;   // a run that never completes fails the scenario instead of hanging the runner
const PEAK_MARGIN = 50;   // two copies with prefetch 4, plus management-API staleness

function roomyCentres(ctx: Ctx, n: number): CentreInput[] {
  const districts = ["District 01", "District 02", "District 03"];
  const perShift = Math.ceil(n / (6 * 3) * 1.3);
  const cap = { general: perShift, ground: Math.ceil(perShift * 0.1), scribe: Math.ceil(perShift * 0.05) };
  return Array.from({ length: 6 }, (_, i) => {
    const district = districts[i % 3] as string;
    return { centreId: uuidFrom(ctx.rng), name: `Centre ${i + 1}, ${district}`, address: `${i + 1} Station Road, ${district}`, district, shifts: { S1: { ...cap }, S2: { ...cap }, S3: { ...cap } } };
  });
}

async function generateDepth(ctx: Ctx): Promise<number> {
  const q = (await ctx.api.admitcard.queues()).queues.find((x) => x.name === "admitcard.generate");
  return q ? q.ready + q.unacked : 0;
}

async function crashFired(ctx: Ctx): Promise<boolean> {
  return (await ctx.api.admitcard.getFaults()).crashPoint === undefined;
}

export async function seatCandidates(ctx: Ctx, tag: string, n: number): Promise<string[]> {
  const people = await registerApplicants(ctx, tag, n, { districts: ["District 01", "District 02", "District 03"], waivedPercent: 100 });
  const ids = people.map((p) => p.candidateId);
  ctx.world.candidateIds.push(...ids);
  await seedCentres(ctx, roomyCentres(ctx, n));
  await ctx.quiesce(registrationDrainMs(n));
  await waitConfirmed(ctx, ids);
  await ctx.quiesce();
  await runAllocation(ctx);
  await ctx.quiesce();
  return (await activeAssignments(ctx)).map((a) => a.candidateId);
}

export const s04: Scenario = {
  id: 4,
  title: "Admit cards, worker killed",
  level: "minimum",
  mustHold: ["INV8"],
  async run(ctx) {
    const { expect } = ctx;
    const n = CARDS[ctx.scale] ?? 3000;
    const seated = await seatCandidates(ctx, "s04", n);
    ctx.world.cardsExpectedFor.push(...seated);
    const workersAtStart = (await ctx.chaos.list(WORKER)).filter((t) => t.state === "running").length;
    await ctx.api.admitcard.setFaults({ crashPoint: CRASH, afterJobs: Math.floor(n / 15), service: WORKER });

    const runId = await startCardRun(ctx);
    let peak = 0;
    let killedAt: number | null = null;
    let crashRestarted = false;
    let progress = await cardRun(ctx, runId);
    const deadline = realNow() + RUN_DEADLINE_MS;
    while (progress.status !== "completed") {
      if (realNow() > deadline) throw new Error(`the card run did not complete within ${RUN_DEADLINE_MS / 1000} s (${progress.done} of ${progress.total} done)`);
      peak = Math.max(peak, await generateDepth(ctx));
      if (!crashRestarted && (await crashFired(ctx))) {
        crashRestarted = true;
        await sleep(1000);
        await ctx.chaos.start(WORKER);   // the copy that died at the crash point comes back, as a restart policy would
      }
      if (killedAt === null && progress.total > 0 && progress.done / progress.total >= 0.4) {
        killedAt = Math.round((100 * progress.done) / progress.total);
        await ctx.chaos.killOne(WORKER);
        // With only one copy left alive nobody would finish the run: bring one back.
        if ((await ctx.chaos.list(WORKER)).filter((t) => t.state === "running").length === 0) await ctx.chaos.start(WORKER);
      }
      await sleep(500);
      progress = await cardRun(ctx, runId);
    }
    const done = await waitCardRun(ctx, runId);
    await ctx.chaos.start(WORKER);   // leave the stack as we found it
    await ctx.api.admitcard.setFaults({});

    expect(crashRestarted, `the crash point ${CRASH} never fired (worker does not call it, or fewer jobs than afterJobs)`);
    expect(killedAt !== null, "no worker was killed (the run finished before 40%?)");
    expect.equal(done.total, seated.length, "the run covers every seated candidate");
    expect.equal(done.done, seated.length, "every card job is done");
    expect(peak <= done.total + PEAK_MARGIN, `admitcard.generate peaked at ${peak}, more than ${done.total} jobs plus prefetch: the sweeper re-enqueued live work`);

    const evidence = await finish(ctx, {
      cards: done.done, seated: seated.length, workersAtStart, killedAtPercent: killedAt ?? "never",
      crashPoint: CRASH, peakQueueDepth: peak,
    });
    return { faults: [`crash point ${CRASH}`, `SIGKILL ${WORKER} at ${killedAt ?? "?"}%`], evidence };
  },
};

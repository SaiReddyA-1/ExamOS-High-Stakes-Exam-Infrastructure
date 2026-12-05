// Scenario 2: allocation for many applicants. No centre is overfilled, every accessibility
// need is met, and running it again gives an identical result. The runner registers every
// applicant itself (so it knows each one's needs), seeds centres with tight general capacity
// but enough ground-floor and scribe seats, runs allocation twice, asks the service to verify,
// and recomputes the result hash from the export on its own.
import { uuidFrom } from "@ph/testkit";
import type { CentreInput } from "@ph/testkit";
import { allocationApi } from "@ph/contracts";
import { seatMeetsNeeds } from "../invariants/inv03.js";
import type { Ctx, Scenario } from "../scenario.js";
import { realNow } from "../time.js";
import { finish } from "./lib/finish.js";
import { activeAssignments, registerApplicants, runAllocation, seedCentres, waitConfirmed } from "./lib/flows.js";
import type { Registered } from "./lib/flows.js";

const APPLICANTS: Record<string, number> = { small: 20_000, medium: 50_000 };
export const S2_DISTRICTS = Array.from({ length: 10 }, (_, i) => `District ${String(i + 1).padStart(2, "0")}`);
const CENTRES_PER_DISTRICT = 2;
const GENERAL_FILL = 0.95;     // general seats for 95% of general demand: some must be unplaced

// Capacity per centre and shift from the demand the runner created itself.
export function tightCentres(ctx: Ctx, people: readonly Registered[], districts: readonly string[], perDistrict: number): CentreInput[] {
  const scribe = people.filter((p) => p.applicant.needs.scribe).length;
  const ground = people.filter((p) => p.applicant.needs.groundFloor && !p.applicant.needs.scribe).length;
  const general = people.length - scribe - ground;
  const slots = districts.length * perDistrict * 3;
  const cap = {
    general: Math.floor((general * GENERAL_FILL) / slots),
    ground: Math.ceil((ground * 1.5) / slots) + 2,
    scribe: Math.ceil((scribe * 2) / slots) + 1,
  };
  return districts.flatMap((district, d) => Array.from({ length: perDistrict }, (_, k) => {
    const no = String(d * perDistrict + k + 1).padStart(2, "0");
    return { centreId: uuidFrom(ctx.rng), name: `Centre ${no}, ${district}`, address: `${no} College Road, ${district}`, district, shifts: { S1: { ...cap }, S2: { ...cap }, S3: { ...cap } } };
  }));
}

export const s02: Scenario = {
  id: 2,
  title: "Allocation, needs met, rerun identical",
  level: "minimum",
  mustHold: ["INV2", "INV3"],
  async run(ctx) {
    const { expect } = ctx;
    const n = APPLICANTS[ctx.scale];
    if (n === undefined) throw new Error("scale full (900,000) is a timing run through allocation's /control/synthetic-load, not this scenario: use small or medium");
    const people = await registerApplicants(ctx, "s02", n, { districts: S2_DISTRICTS, groundPercent: 5, scribePercent: 1, waivedPercent: 100 });
    const ids = people.map((p) => p.candidateId);
    ctx.world.candidateIds.push(...ids);
    await seedCentres(ctx, tightCentres(ctx, people, S2_DISTRICTS, CENTRES_PER_DISTRICT));
    await ctx.quiesce();
    await waitConfirmed(ctx, ids, 900_000);
    await ctx.quiesce();

    const t0 = realNow();
    const one = await runAllocation(ctx);
    const firstRunMs = realNow() - t0;
    const two = await runAllocation(ctx);
    const verify = allocationApi.VerifyAllocationResponseSchema.parse(await ctx.api.allocation.verify());

    expect.equal(one.run.resultHash, one.exportHash, "run 1: stored result hash equals the hash the runner computed from the export");
    expect.equal(two.exportHash, one.exportHash, "run 2 on the same data gives an identical result");
    expect.equal(two.run.resultHash, one.run.resultHash, "run 2 stored hash equals run 1");
    expect(verify.match && verify.storedHash === one.exportHash, `verify endpoint must match the runner's hash (${JSON.stringify(verify)})`);
    expect.equal(one.run.assigned + one.run.unplaced, n, "assigned plus unplaced equals the applicants");
    expect(one.run.unplaced > 0, "general capacity was tight, so some applicants must be unplaced");

    const seats = new Map((await activeAssignments(ctx)).map((a) => [a.candidateId, a]));
    const withNeeds = people.filter((p) => p.applicant.needs.scribe || p.applicant.needs.groundFloor);
    const unseated = withNeeds.filter((p) => !seats.has(p.candidateId));
    const wrongType = withNeeds.filter((p) => { const s = seats.get(p.candidateId); return s !== undefined && !seatMeetsNeeds(p.applicant.needs, s.seatType); });
    expect(unseated.length === 0, `${unseated.length} applicants with an accessibility need were not seated although accessible seats were free (first: ${unseated[0]?.candidateId})`);
    expect(wrongType.length === 0, `${wrongType.length} applicants with a need got a seat that does not meet it`);

    const evidence = await finish(ctx, {
      applicants: n, assigned: one.run.assigned, unplaced: one.run.unplaced, withNeeds: withNeeds.length,
      firstRunSeconds: (firstRunMs / 1000).toFixed(1), resultHash: one.exportHash.slice(0, 12),
    });
    return { faults: ["none (tight capacity)"], evidence };
  },
};

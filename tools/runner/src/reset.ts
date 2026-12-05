// Reset every service and simulator before a scenario. A component that cannot be
// reset makes the scenario fail at once: running on top of old data would make every
// later count meaningless.
import type { ServiceClients } from "./clients/services.js";
import type { SimulatorClients } from "./clients/simulators.js";
import { WAIT_TIERS } from "@ph/contracts";
import type { MgmtSource } from "./quiesce.js";
import type { ReadOnlyS3 } from "./s3.js";

// Buckets whose keys are built from ids that restart at every reset (candidate ids, revision numbers).
// Sheet images are content addressed and hash checked, so they stay.
export const RESET_BUCKETS = ["admit-cards", "photos", "snapshots"] as const;

export interface ResetOutcome { reset: string[]; failed: { name: string; reason: string }[] }

export async function resetAll(services: ServiceClients, sims: SimulatorClients, seed: number, mgmt: MgmtSource | null = null, s3: Pick<ReadOnlyS3, "clearBucket"> | null = null): Promise<ResetOutcome> {
  const jobs: [string, Promise<unknown>][] = [
    ...Object.entries(services).map(([name, svc]) => [name, svc.reset()] as [string, Promise<unknown>]),
    ...Object.entries(sims).map(([name, sim]) => [`sim-${name}`, sim.reset(seed)] as [string, Promise<unknown>]),
    ...(s3 ? RESET_BUCKETS.map((b) => [`bucket-${b}`, s3.clearBucket(b)] as [string, Promise<unknown>]) : []),
    // Wait tier queues belong to no single service: a retry parked there would reach the next scenario.
    ...(mgmt ? [["wait-queues", mgmt.purge(WAIT_TIERS.map((t) => t.name))] as [string, Promise<unknown>]] : []),
  ];
  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  const out: ResetOutcome = { reset: [], failed: [] };
  settled.forEach((s, i) => {
    const name = (jobs[i] as [string, Promise<unknown>])[0];
    if (s.status === "fulfilled") out.reset.push(name);
    else out.failed.push({ name, reason: s.reason instanceof Error ? s.reason.message : String(s.reason) });
  });
  return out;
}

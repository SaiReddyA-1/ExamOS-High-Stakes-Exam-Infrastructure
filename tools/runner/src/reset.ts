// Reset every service and simulator before a scenario. A component that cannot be
// reset makes the scenario fail at once: running on top of old data would make every
// later count meaningless.
import type { ServiceClients } from "./clients/services.js";
import type { SimulatorClients } from "./clients/simulators.js";

export interface ResetOutcome { reset: string[]; failed: { name: string; reason: string }[] }

export async function resetAll(services: ServiceClients, sims: SimulatorClients, seed: number): Promise<ResetOutcome> {
  const jobs: [string, Promise<unknown>][] = [
    ...Object.entries(services).map(([name, svc]) => [name, svc.reset()] as [string, Promise<unknown>]),
    ...Object.entries(sims).map(([name, sim]) => [`sim-${name}`, sim.reset(seed)] as [string, Promise<unknown>]),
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

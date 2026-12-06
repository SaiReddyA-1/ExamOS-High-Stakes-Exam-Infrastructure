// Typed clients for the five simulators (PLAN.md section H). Every simulator has
// /health, /control/faults, /control/reset (with the seed) and /control/ledger.
// Ledger shapes are defined by the simulator packages (wave 1); the runner reads them as unknown.
import type { SimulatorName } from "../config.js";
import { createHttpClient } from "./http.js";
import type { HttpClient } from "./http.js";

function common(c: HttpClient) {
  return {
    health: () => c.get<unknown>("/health", { token: null }),
    setFaults: (faults: Record<string, unknown>) => c.put<unknown>("/control/faults", faults),
    getFaults: () => c.get<Record<string, unknown>>("/control/faults"),
    reset: (seed: number) => c.post<unknown>("/control/reset", { seed }),
    ledger: <T = unknown>() => c.get<T>("/control/ledger"),
  };
}

// The hub answers an upload or a resume only when its whole run is over (a batch of 400 sent twice at once took
// more than the 15 s default on the laptop in G1, scenario 7 seed 1 r2), so these two calls get the same limit
// as waiting for the hub to go idle.
export const HUB_RUN_TIMEOUT_MS = 300_000;

function hub(c: HttpClient) {
  return {
    upload: (body: {
      hubId: string; batchRef: string; shiftId: string; candidateIds: string[]; seed: number;
      unreadablePercent?: number; corruptRefs?: string[]; breakAfter?: number; concurrency?: number; resendAll?: boolean;
    }) => c.post<unknown>("/control/hub/upload", body, { timeoutMs: HUB_RUN_TIMEOUT_MS }),
    resume: (body: { hubId: string; batchRef: string }) => c.post<unknown>("/control/hub/resume", body, { timeoutMs: HUB_RUN_TIMEOUT_MS }),
  };
}

const EXTRA: Partial<Record<SimulatorName, (c: HttpClient) => Record<string, unknown>>> = { hub };

export type SimulatorClient = ReturnType<typeof common> & { http: HttpClient };
export type SimulatorClients = { [K in SimulatorName]: SimulatorClient } & { hub: SimulatorClient & ReturnType<typeof hub> };

export function createSimulatorClients(urls: Record<SimulatorName, string>, token: string, timeoutMs: number): SimulatorClients {
  const out = {} as Record<SimulatorName, unknown>;
  for (const name of Object.keys(urls) as SimulatorName[]) {
    const http = createHttpClient(`sim-${name}`, urls[name], { token, timeoutMs });
    out[name] = { ...common(http), ...(EXTRA[name]?.(http) ?? {}), http };
  }
  return out as SimulatorClients;
}

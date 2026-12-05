// Moves business time for the whole platform. Every service reads the same offset key
// from Redis, so one POST /control/clock to any reachable service moves them all.
import type { ServiceClients } from "./clients/services.js";
import { UnreachableError } from "./clients/http.js";

export interface RunnerClock {
  advance(ms: number): Promise<unknown>;
  setTo(iso: string): Promise<unknown>;
}

export function createRunnerClock(services: ServiceClients): RunnerClock {
  async function post(body: { advanceMs: number } | { setTo: string }): Promise<unknown> {
    const errors: string[] = [];
    for (const svc of Object.values(services)) {
      try {
        return await svc.clock(body);
      } catch (err) {
        if (!(err instanceof UnreachableError)) throw err;
        errors.push(err.message);
      }
    }
    throw new UnreachableError("clock", `no service accepted /control/clock (${errors.join("; ")})`);
  }
  return {
    advance: (ms) => post({ advanceMs: ms }),
    setTo: (iso) => post({ setTo: iso }),
  };
}

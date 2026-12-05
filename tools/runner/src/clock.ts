// Moves business time for the whole platform. Every service reads the same offset key
// from Redis, so one POST /control/clock to any reachable service moves them all. Each
// call returns { offsetMs, now } with `now` the business time after the change (ISO),
// which scenarios use to compute deadlines such as publishAt.
import type { ClockResponse } from "@ph/contracts";
import type { ServiceClients } from "./clients/services.js";
import { UnreachableError } from "./clients/http.js";

export interface RunnerClock {
  advance(ms: number): Promise<ClockResponse>;
  setTo(iso: string): Promise<ClockResponse>;
  /** Offset back to 0 (business time equals real time). /control/reset also does this. */
  reset(): Promise<ClockResponse>;
  /** Business now without moving it (an advance of 0). */
  now(): Promise<ClockResponse>;
}

export function createRunnerClock(services: ServiceClients): RunnerClock {
  async function post(body: { advanceMs: number } | { setTo: string } | { reset: true }): Promise<ClockResponse> {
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
    reset: () => post({ reset: true }),
    now: () => post({ advanceMs: 0 }),
  };
}

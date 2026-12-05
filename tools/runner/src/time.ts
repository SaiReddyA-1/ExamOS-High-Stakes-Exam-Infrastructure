// Technical time for the runner (timeouts, poll intervals, durations). It is monotonic
// and never moved by /control/clock. Business time lives in the services; the runner
// moves it through clock.ts and never reads the wall clock for business decisions.
import { performance } from "node:perf_hooks";
import { setTimeout as sleepTimer } from "node:timers/promises";

export function realNow(): number {
  return performance.now();
}

export function sleep(ms: number): Promise<void> {
  return sleepTimer(ms).then(() => undefined);
}

export class TimeoutError extends Error {
  override name = "TimeoutError";
}

// Polls fn until it returns something other than undefined, null or false.
export async function waitFor<T>(
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs: number,
  label = "condition",
  intervalMs = 250,
): Promise<T> {
  const deadline = realNow() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v !== undefined && v !== null && v !== false) return v;
    } catch (err) {
      lastError = err;
    }
    if (realNow() >= deadline) {
      const why = lastError instanceof Error ? ` (last error: ${lastError.message})` : "";
      throw new TimeoutError(`timed out after ${timeoutMs} ms waiting for ${label}${why}`);
    }
    await sleep(intervalMs);
  }
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

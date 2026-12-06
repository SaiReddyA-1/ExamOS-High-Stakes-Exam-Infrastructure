/**
 * A small circuit breaker: after `limit` failures in a row it is open for `pauseMs`. Time is passed in (real
 * milliseconds), so the logic stays pure. A success closes it and resets the count.
 */
export interface Breaker {
  /** how long (real ms) a caller should wait before calling the vendor; 0 when closed */
  waitMs(nowMs: number): number;
  success(): void;
  failure(nowMs: number): void;
}

export function createBreaker(limit: number, pauseMs: number): Breaker {
  let failures = 0;
  let openUntil = 0;
  return {
    waitMs: (nowMs) => Math.max(0, openUntil - nowMs),
    success() {
      failures = 0;
      openUntil = 0;
    },
    failure(nowMs) {
      failures += 1;
      if (failures >= limit) {
        openUntil = nowMs + pauseMs;
        failures = 0;
      }
    },
  };
}

/**
 * Delay before the next status check of a pending attempt: base * 2^n (2, 4, 8 ... minutes), capped, then
 * scaled by a random factor between 0.5 and 1 so many attempts do not all ask at the same moment.
 * `unit` is a number in [0, 1) from the caller (so this stays a pure function).
 */
export function checkDelayMs(checkAttempts: number, baseMs: number, maxMs: number, unit: number): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.min(checkAttempts, 30));
  return Math.round(exponential * (0.5 + 0.5 * unit));
}

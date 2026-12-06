export type WaitVerdict = "wake" | "keep" | "overshoot" | "timeout";

export interface WaitFacts {
  /** the response sets equal what intake.closed promised */
  complete: boolean;
  /** scoring holds more responses than the closed set promised: waiting can never heal that */
  overshoot: boolean;
  waitedMs: number;
  limitMs: number;
}

/**
 * What the worker tick does with a normalise step that is waiting for completeness (audit F5): wake it when the
 * sets match, fail it with an alert when more sheets arrived than the closed intake promised or when it has waited
 * longer than the limit, otherwise keep waiting. Nothing waits for ever.
 */
export function waitVerdict(f: WaitFacts): WaitVerdict {
  if (f.complete) return "wake";
  if (f.overshoot) return "overshoot";
  if (f.waitedMs >= f.limitMs) return "timeout";
  return "keep";
}

/** A chunk the sweeper has put back on the queue `sweeps` times: past the cap it is failed, not re-enqueued again. */
export function chunkSweepVerdict(sweeps: number, maxSweeps: number): "requeue" | "give_up" {
  return sweeps >= maxSweeps ? "give_up" : "requeue";
}

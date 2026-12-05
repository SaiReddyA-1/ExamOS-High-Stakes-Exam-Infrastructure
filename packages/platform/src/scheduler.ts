import { logger } from "./logger.js";
import { newTraceId, withTrace } from "./trace.js";

/**
 * Runs fn every intervalMs of real time, one run at a time, each in a new trace. An error is logged and the
 * next interval tries again (a PostgreSQL or broker restart must not kill the process). Returns a stop function.
 */
export function every(name: string, intervalMs: number, fn: () => Promise<void>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const run = async (): Promise<void> => {
    try {
      await withTrace(newTraceId(), fn);
    } catch (err) {
      logger.warn({ tick: name, err: err instanceof Error ? err.name : "unknown" }, "tick failed");
    }
    if (!stopped) {
      timer = setTimeout(() => void run(), intervalMs);
      timer.unref();
    }
  };

  timer = setTimeout(() => void run(), intervalMs);
  timer.unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

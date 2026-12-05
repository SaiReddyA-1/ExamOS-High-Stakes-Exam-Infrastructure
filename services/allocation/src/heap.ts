// Peak heap of a long job, sampled while it runs (logged with the run so the memory claim is measured).
export interface HeapPeak {
  stop(): number;
}

const MAX_SAMPLING_MS = 30 * 60_000;

/** Samples heapUsed every 100 ms and at the end; stop() returns the peak in whole megabytes. */
export function trackHeapPeak(): HeapPeak {
  let peak = process.memoryUsage().heapUsed;
  const startedAt = performance.now();
  const timer = setInterval(() => {
    if (performance.now() - startedAt > MAX_SAMPLING_MS) clearInterval(timer); // a job that threw never calls stop()
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }, 100);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      peak = Math.max(peak, process.memoryUsage().heapUsed);
      return Math.round(peak / 1048576);
    },
  };
}

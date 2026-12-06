// Small helpers for scenario code: business-time arithmetic on ISO strings (the runner never
// reads the wall clock and may not construct dates from it), a bounded concurrency pool, and
// a wait for a value to stop changing.
import { realNow, sleep, TimeoutError } from "../../time.js";

function civilFromDays(z0: number): [number, number, number] {
  // Days since 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's algorithm).
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

// Epoch milliseconds to "YYYY-MM-DDTHH:MM:SS.mmmZ".
export function isoFromMs(ms: number): string {
  const days = Math.floor(ms / 86400000);
  const rest = ms - days * 86400000;
  const [y, m, d] = civilFromDays(days);
  const h = Math.floor(rest / 3600000);
  const mi = Math.floor((rest % 3600000) / 60000);
  const s = Math.floor((rest % 60000) / 1000);
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}.${pad(rest % 1000, 3)}Z`;
}

// Business time plus a duration, from an ISO string the services gave us.
export function isoPlusMs(iso: string, ms: number): string {
  const base = Date.parse(iso);
  if (Number.isNaN(base)) throw new RangeError(`not an ISO time: ${iso}`);
  return isoFromMs(base + ms);
}

// After the first failure no worker takes a new item, and the pool rejects only once the calls already in
// flight have settled: a failed step must not leave work running against the stack into the next scenario.
export async function pool<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  async function worker(): Promise<void> {
    while (!failed) {
      const i = next++;
      if (i >= items.length) return;
      try {
        out[i] = await fn(items[i] as T, i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }
  const settled = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  const first = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (first) throw first.reason;
  return out;
}

// Polls read() until it returns the same value `polls` times in a row (compared as JSON).
export async function waitStable<T>(read: () => Promise<T>, label: string, timeoutMs: number, intervalMs = 700, polls = 3): Promise<T> {
  const deadline = realNow() + timeoutMs;
  let last = "";
  let same = 0;
  for (;;) {
    const v = await read();
    const text = JSON.stringify(v);
    same = text === last ? same + 1 : 1;
    last = text;
    if (same >= polls) return v;
    if (realNow() > deadline) throw new TimeoutError(`timed out after ${timeoutMs} ms waiting for ${label} to settle`);
    await sleep(intervalMs);
  }
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

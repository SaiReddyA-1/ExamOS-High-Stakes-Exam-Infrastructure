import type { Redis } from "ioredis";

// This file is the only place allowed to read the system clock.
const OFFSET_KEY = "ph:clock:offset_ms";
const POLL_MS = 250;

let offsetMs = 0;
// Counts local writes (setOffset). A poll that started before a write drops what it read: its GET may
// predate the write, and applying it would put the old offset back in this process (and, if the key then
// disappears, write the old offset back to Redis for every process).
let writes = 0;
let mode: "system" | "controllable" = "system";
let source: (() => Redis | undefined) | undefined;
let timer: NodeJS.Timeout | undefined;

/**
 * Reads the shared offset. /control/clock and /control/reset always write the key (a reset writes "0"), so a
 * missing key means Redis lost its data (a restart without persistence), not that time went back to real
 * time. In that case this process keeps the offset it holds and writes it back with NX, so the first process
 * to notice restores it for every other process and a second writer cannot overwrite the first.
 */
async function poll(): Promise<void> {
  const redis = source?.();
  if (!redis) return;
  const seen = writes;
  try {
    const raw = await redis.get(OFFSET_KEY);
    if (seen !== writes) return;
    if (raw === null) {
      if (offsetMs !== 0) await redis.set(OFFSET_KEY, String(offsetMs), "NX");
      return;
    }
    const n = Number(raw);
    if (Number.isFinite(n)) offsetMs = n;
  } catch {
    // Redis is down: keep the last offset.
  }
}

export const clock = {
  /** Business time: moves with /control/clock. */
  now(): Date {
    return new Date(Date.now() + (mode === "controllable" ? offsetMs : 0));
  },
  iso(): string {
    return clock.now().toISOString();
  },
  /** Technical time in ms: never offset. */
  realNow(): number {
    return Date.now();
  },
  offset(): number {
    return mode === "controllable" ? offsetMs : 0;
  },
  /** Parses an ISO string to epoch ms (here so other files never touch Date). */
  parseIso(iso: string): number {
    return Date.parse(iso);
  },
  /** Advances business time by ms and stores the offset where every process of this slot reads it. */
  async advance(ms: number): Promise<number> {
    await clock.setOffset(offsetMs + ms);
    return offsetMs;
  },
  async setTo(iso: string): Promise<number> {
    await clock.setOffset(Date.parse(iso) - Date.now());
    return offsetMs;
  },
  async setOffset(ms: number): Promise<void> {
    const redis = source?.();
    writes += 1;
    if (redis) await redis.set(OFFSET_KEY, String(ms));
    writes += 1;
    offsetMs = ms;
  },
};

/** Called once at process start. In controllable mode the offset is polled from Redis every 250 ms of real time. */
export function initClock(options: { mode: "system" | "controllable"; redis: () => Redis | undefined }): void {
  mode = options.mode;
  source = options.redis;
  if (timer) clearInterval(timer);
  offsetMs = 0;
  if (mode === "controllable") {
    void poll();
    timer = setInterval(() => void poll(), POLL_MS);
    timer.unref();
  }
}

export function stopClock(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

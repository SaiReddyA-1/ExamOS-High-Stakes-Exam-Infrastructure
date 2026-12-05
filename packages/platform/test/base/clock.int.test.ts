import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { clock } from "../../src/index.js";
import { jsonLines, postJson, runChild, startTestApp, waitFor, type TestApp } from "./helpers.js";

let app: TestApp;
const children: { kill: () => boolean }[] = [];

beforeAll(async () => {
  app = await startTestApp({});
});

afterAll(async () => {
  for (const c of children) c.kill();
  await postJson(`${app.base}/control/clock`, { reset: true });
  await app.close();
});

function startChild(env: Record<string, string> = {}) {
  const child = runChild("clock-child.ts", env);
  children.push(child);
  return { child, out: jsonLines(child) };
}

const lastOf = (out: { lines: Record<string, unknown>[] }): { offset: number; real: number; now: number } | undefined =>
  out.lines.at(-1) as { offset: number; real: number; now: number } | undefined;

describe("clock", () => {
  it("shows an offset set in one process to another process within 500 ms, while realNow does not move", async () => {
    const { out } = startChild();
    await waitFor(async () => out.lines.length > 2);
    expect(lastOf(out)?.offset).toBe(0);

    const hour = 3_600_000;
    const sent = clock.realNow();
    const res = await postJson(`${app.base}/control/clock`, { advanceMs: hour });
    expect(res.status).toBe(200);
    const seen = await waitFor(async () => {
      const l = lastOf(out);
      return l && l.offset === hour ? l : undefined;
    }, 3000, 20);
    expect(clock.realNow() - sent).toBeLessThan(500);

    // business time moved by an hour, technical time did not
    expect(seen.now - seen.real).toBeGreaterThanOrEqual(hour - 50);
    expect(Math.abs(seen.real - clock.realNow())).toBeLessThan(2000);
    expect(clock.offset()).toBe(hour);
    expect(clock.now().getTime() - clock.realNow()).toBeGreaterThanOrEqual(hour - 50);
  });

  it("sets an absolute time and resets", async () => {
    const target = "2030-01-01T00:00:00+05:30";
    const res = await postJson(`${app.base}/control/clock`, { setTo: target });
    const body = (await res.json()) as { now: string };
    expect(Math.abs(clock.parseIso(body.now) - clock.parseIso(target))).toBeLessThan(2000);
    const reset = await postJson(`${app.base}/control/clock`, { reset: true });
    expect(((await reset.json()) as { offsetMs: number }).offsetMs).toBe(0);
  });

  it("keeps the offset when the Redis key disappears (Redis restarted without persistence) and writes it back", async () => {
    const { out } = startChild();
    // A child can take seconds to boot on a busy machine: wait until it reports before moving the clock.
    await waitFor(async () => out.lines.length > 2);
    const hour = 3_600_000;
    await postJson(`${app.base}/control/clock`, { advanceMs: hour });
    await waitFor(async () => lastOf(out)?.offset === hour, 3000, 20);

    const probe = new Redis(app.config.REDIS_URL, { lazyConnect: true });
    await probe.connect();
    try {
      await probe.del("ph:clock:offset_ms");
      // Several poll rounds later: every process still has the offset, and one of them restored the key.
      await new Promise((r) => setTimeout(r, 800));
      expect(clock.offset()).toBe(hour);
      expect(lastOf(out)?.offset).toBe(hour);
      expect(Number(await probe.get("ph:clock:offset_ms"))).toBe(hour);

      // Only /control/clock and /control/reset move it back to 0, and 0 is then kept.
      await postJson(`${app.base}/control/clock`, { reset: true });
      await waitFor(async () => lastOf(out)?.offset === 0, 3000, 20);
      expect(await probe.get("ph:clock:offset_ms")).toBe("0");
      await probe.del("ph:clock:offset_ms");
      await new Promise((r) => setTimeout(r, 600));
      expect(clock.offset()).toBe(0);
      expect(await probe.get("ph:clock:offset_ms")).toBeNull();
    } finally {
      probe.disconnect();
    }
  });

  it("rejects a malformed clock request", async () => {
    expect((await postJson(`${app.base}/control/clock`, { advanceMs: "soon" })).status).toBe(400);
    expect((await postJson(`${app.base}/control/clock`, {})).status).toBe(400);
  });

  it("keeps two slots apart: a process on another Redis DB does not see this slot's offset", async () => {
    // DB 15 belongs to no slot (slots are 1 to 9, the full stack is 0); slot 2 is another agent's live slot.
    const slot2Redis = app.config.REDIS_URL.replace(/\/\d+$/, "/15");
    const { out } = startChild({ REDIS_URL: slot2Redis });
    await postJson(`${app.base}/control/clock`, { advanceMs: 7_200_000 });
    await waitFor(async () => out.lines.length > 4);
    await new Promise((r) => setTimeout(r, 700));
    expect(lastOf(out)?.offset).toBe(0);

    const probe = new Redis(slot2Redis, { lazyConnect: true });
    await probe.connect();
    expect(await probe.get("ph:clock:offset_ms")).toBeNull();
    probe.disconnect();
    await postJson(`${app.base}/control/clock`, { reset: true });
  });
});

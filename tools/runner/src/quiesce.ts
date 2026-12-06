// Wait until the system is quiet: every work queue has 0 ready and 0 unacked messages,
// and every service's outbox has 0 unpublished rows, on two polls in a row. Queues with no
// consumer are skipped (nothing can drain them). Sources: GET /ops/queues of every reachable service and, when
// configured, the RabbitMQ management API for the shared wait-tier queues (`ph.wait.*`)
// that no single service owns. Other queues come only from their own service: every
// process declares every queue at boot, so a queue of a service that is not running can
// hold messages that nothing will consume, and must not keep the wait going. Dead-letter
// queues are not counted: a message there has stopped moving on purpose.
import { QueuesResponseSchema, WAIT_TIERS, type QueuesResponse } from "@ph/contracts";
import { z } from "zod";
import type { ServiceClients } from "./clients/services.js";
import { HttpStatusError, UnreachableError } from "./clients/http.js";
import type { Log } from "./log.js";
import { realNow, sleep } from "./time.js";

export interface QueueDepth { name: string; ready: number; unacked: number; consumers?: number }

export class QuiesceError extends Error {
  override name = "QuiesceError";
}

// GET /ops/queues, exactly { queues: [{ name, exists, ready, unacked, consumers }], outbox?: { unpublished, oldestAgeMs } }.
// Unpublished outbox rows are committed facts not yet on the broker: they count as a busy pseudo queue
// named `<service>.outbox`, so a check never runs while a fact still waits in an outbox.
export function parseQueues(body: QueuesResponse | unknown, service = "service"): QueueDepth[] {
  const parsed = QueuesResponseSchema.parse(body);
  const depths: QueueDepth[] = parsed.queues.map(({ name, ready, unacked, consumers }) => ({ name, ready, unacked, consumers }));
  if (parsed.outbox) depths.push({ name: `${service}.outbox`, ready: parsed.outbox.unpublished, unacked: 0 });
  return depths;
}

// The management API's own shape for GET /api/queues/<vhost>?columns=name,messages_ready,messages_unacknowledged.
// A queue with no statistics yet has no message fields: counted as 0.
const MgmtQueuesSchema = z.array(z.object({
  name: z.string(),
  messages_ready: z.number().int().nonnegative().default(0),
  messages_unacknowledged: z.number().int().nonnegative().default(0),
}));

const WAIT_QUEUES = new Set<string>(WAIT_TIERS.map((t) => t.name));

export function parseMgmtWaitQueues(body: unknown): QueueDepth[] {
  return MgmtQueuesSchema.parse(body)
    .filter((q) => WAIT_QUEUES.has(q.name))
    .map((q) => ({ name: q.name, ready: q.messages_ready, unacked: q.messages_unacknowledged }));
}

export const isDeadLetter = (name: string) => name.endsWith(".dlq");

// A queue with messages and no consumer is NOT ignored: work waiting for workers that are gone (every copy
// killed, channels not reconnected) is the dead worker pool the wait exists to catch, and it fails the
// scenario when the timeout ends. Only queues named in `expectedIdle` (a stub service's queues, set with
// QUIESCE_IDLE_QUEUES) are skipped. Sources without a consumer count (outbox, wait tiers) are always counted.
export function busyQueues(depths: readonly QueueDepth[], expectedIdle: readonly string[] = []): QueueDepth[] {
  return depths.filter((q) => !isDeadLetter(q.name) && !expectedIdle.includes(q.name) && (q.ready > 0 || q.unacked > 0));
}

export const noConsumer = (q: QueueDepth) => q.consumers === 0;

export interface MgmtSource { read(): Promise<QueueDepth[]>; purge(names: readonly string[]): Promise<void> }

// RABBITMQ_MGMT_URL carries credentials (http://user:pass@host:port); fetch refuses them
// in the URL, so they move to a Basic header. The vhost is the path of RABBITMQ_URL.
export function createMgmtSource(mgmtUrl: string, amqpUrl: string, timeoutMs: number): MgmtSource {
  const u = new URL(mgmtUrl);
  const auth = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64");
  const vhost = decodeURIComponent(new URL(amqpUrl).pathname.replace(/^\//, "")) || "/";
  const base = `${u.protocol}//${u.host}`;
  return {
    async read() {
      const res = await fetch(`${base}/api/queues/${encodeURIComponent(vhost)}?columns=name,messages_ready,messages_unacknowledged`, {
        headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(timeoutMs),
      }).catch((err: unknown) => { throw new UnreachableError("rabbitmq-management", err instanceof Error ? err.message : String(err)); });
      if (!res.ok) throw new UnreachableError("rabbitmq-management", `status ${res.status}`);
      return parseMgmtWaitQueues(await res.json());
    },
    // Empty the named queues (the wait tiers) so a retry from the last scenario cannot arrive in the next one.
    async purge(names) {
      for (const name of names) {
        const res = await fetch(`${base}/api/queues/${encodeURIComponent(vhost)}/${encodeURIComponent(name)}/contents`, {
          method: "DELETE", headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(timeoutMs),
        }).catch((err: unknown) => { throw new Error(`management purge of ${name} failed: ${err instanceof Error ? err.message : String(err)}`); });
        if (!res.ok && res.status !== 404) throw new Error(`management purge of ${name} failed: status ${res.status}`);
      }
    },
  };
}

interface QuiesceDeps {
  services: ServiceClients;
  mgmt: MgmtSource | null;
  log: Log;
  timeoutMs: number;
  stableMs: number;
  intervalMs?: number;
  expectedIdle?: readonly string[];
}

// How many polls in a row one source may fail with an error before the wait gives up. A failed poll never
// counts as quiet: it only spares the scenario from one overloaded moment (G1-lite S2 r4 died on one 500 from
// payments /ops/queues when the broker's management API missed its window).
export const SOURCE_FAILURE_LIMIT = 5;

interface ReadResult { answered: number; busy: QueueDepth[]; failed: Map<string, unknown> }

async function readAll(deps: QuiesceDeps): Promise<ReadResult> {
  const named: [string, Promise<QueueDepth[]>][] = Object.entries(deps.services).map(([name, svc]) => [name, (async () => parseQueues(await svc.queues(), name))()]);
  // A configured management API that fails is an error, never "a stopped component": the wait tier queues
  // would go unobserved and a delayed retry would be invisible.
  if (deps.mgmt) named.push(["rabbitmq-management", deps.mgmt.read().catch((err: unknown) => { throw new QuiesceError(`management API failed: ${err instanceof Error ? err.message : String(err)}`); })]);
  const settled = await Promise.allSettled(named.map(([, p]) => p));
  // A stopped service is a valid scenario state; a service that answers with an error or the wrong shape is not.
  const down = (err: unknown) => err instanceof UnreachableError || (err instanceof HttpStatusError && err.status >= 502 && err.status <= 504);
  const failed = new Map<string, unknown>();
  settled.forEach((s, i) => {
    if (s.status === "rejected" && !down(s.reason)) failed.set((named[i] as [string, unknown])[0], s.reason);
  });
  // A wrong shape is a bug in the contract, not load: fail at once.
  for (const err of failed.values()) if (err instanceof z.ZodError) throw err;
  const ok = settled.filter((s): s is PromiseFulfilledResult<QueueDepth[]> => s.status === "fulfilled");
  return { answered: ok.length, busy: busyQueues(ok.flatMap((s) => s.value), deps.expectedIdle), failed };
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function quiesce(deps: QuiesceDeps): Promise<{ polls: number; ms: number }> {
  const start = realNow();
  const interval = deps.intervalMs ?? 500;
  let quietSince: number | null = null;
  let quietPolls = 0;
  let lastBusy: QueueDepth[] = [];
  let everAnswered = false;
  const failStreak = new Map<string, number>();
  for (let polls = 1; ; polls++) {
    const { answered, busy, failed } = await readAll(deps);
    everAnswered ||= answered > 0;
    for (const name of [...failStreak.keys()]) if (!failed.has(name)) failStreak.delete(name);
    for (const [name, err] of failed) {
      const streak = (failStreak.get(name) ?? 0) + 1;
      failStreak.set(name, streak);
      if (streak >= SOURCE_FAILURE_LIMIT) throw new QuiesceError(`${name} queue depths failed ${streak} polls in a row: ${reasonOf(err)}`);
      deps.log("queue source failed, trying again", { source: name, streak, reason: reasonOf(err).slice(0, 200) });
    }
    const now = realNow();
    if (failed.size === 0 && answered > 0 && busy.length === 0) {
      quietSince ??= now;
      quietPolls++;
      if (quietPolls >= 2 && now - quietSince >= deps.stableMs) return { polls, ms: now - start };
    } else {
      quietSince = null;
      quietPolls = 0;
      lastBusy = busy;
    }
    if (now - start > deps.timeoutMs) {
      if (!everAnswered) throw new QuiesceError("no queue source reachable (no service /ops/queues and no management API)");
      const top = lastBusy.slice(0, 5).map((q) => `${q.name} ready ${q.ready} unacked ${q.unacked}${noConsumer(q) ? " with no consumer (workers down?)" : ""}`).join("; ");
      const failing = failed.size > 0 ? `; queue depths failing: ${[...failed].map(([name, err]) => `${name} (${reasonOf(err).slice(0, 200)})`).join("; ")}` : "";
      throw new QuiesceError(`queues not quiet after ${deps.timeoutMs} ms: ${top}${failing}`);
    }
    if (polls % 20 === 0) deps.log("waiting for queues", { busy: lastBusy.length });
    await sleep(failed.size > 0 ? interval * 2 ** Math.min(Math.max(...failStreak.values()), 4) : interval);
  }
}

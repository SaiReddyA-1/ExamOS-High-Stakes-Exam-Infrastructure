// Wait until the system is quiet: every work queue has 0 ready and 0 unacked messages
// on two polls in a row. Sources: GET /ops/queues of every reachable service and, when
// configured, the RabbitMQ management API for the whole vhost (covers the shared wait
// queues that no single service owns). Dead-letter queues are not counted: a message
// there has stopped moving on purpose.
import type { ServiceClients } from "./clients/services.js";
import { UnreachableError } from "./clients/http.js";
import type { Log } from "./log.js";
import { realNow, sleep } from "./time.js";

export interface QueueDepth { name: string; ready: number; unacked: number }

export class QuiesceError extends Error {
  override name = "QuiesceError";
}

const num = (...values: unknown[]): number | undefined => {
  for (const v of values) if (typeof v === "number" && Number.isFinite(v)) return v;
  return undefined;
};

// Accepts the management API field names and camelCase, as an array or under queues/items.
export function parseQueues(body: unknown): QueueDepth[] {
  const list = Array.isArray(body) ? body
    : Array.isArray((body as { queues?: unknown })?.queues) ? (body as { queues: unknown[] }).queues
    : Array.isArray((body as { items?: unknown })?.items) ? (body as { items: unknown[] }).items
    : [];
  return list.flatMap((q) => {
    const r = q as Record<string, unknown>;
    if (typeof r.name !== "string") return [];
    const unacked = num(r.messages_unacknowledged, r.messagesUnacknowledged, r.unacked) ?? 0;
    const ready = num(r.messages_ready, r.messagesReady, r.ready) ?? Math.max(0, (num(r.messages, r.depth) ?? 0) - unacked);
    return [{ name: r.name, ready, unacked }];
  });
}

export const isDeadLetter = (name: string) => name.endsWith(".dlq");

export function busyQueues(depths: readonly QueueDepth[]): QueueDepth[] {
  return depths.filter((q) => !isDeadLetter(q.name) && (q.ready > 0 || q.unacked > 0));
}

export interface MgmtSource { read(): Promise<QueueDepth[]> }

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
      return parseQueues(await res.json());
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
}

async function readAll(deps: QuiesceDeps): Promise<{ answered: number; busy: QueueDepth[] }> {
  const sources: Promise<QueueDepth[]>[] = Object.values(deps.services).map(async (svc) => parseQueues(await svc.queues()));
  if (deps.mgmt) sources.push(deps.mgmt.read());
  const settled = await Promise.allSettled(sources);
  const ok = settled.filter((s): s is PromiseFulfilledResult<QueueDepth[]> => s.status === "fulfilled");
  return { answered: ok.length, busy: busyQueues(ok.flatMap((s) => s.value)) };
}

export async function quiesce(deps: QuiesceDeps): Promise<{ polls: number; ms: number }> {
  const start = realNow();
  const interval = deps.intervalMs ?? 500;
  let quietSince: number | null = null;
  let quietPolls = 0;
  let lastBusy: QueueDepth[] = [];
  let everAnswered = false;
  for (let polls = 1; ; polls++) {
    const { answered, busy } = await readAll(deps);
    everAnswered ||= answered > 0;
    const now = realNow();
    if (answered > 0 && busy.length === 0) {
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
      const top = lastBusy.slice(0, 5).map((q) => `${q.name} ready ${q.ready} unacked ${q.unacked}`).join("; ");
      throw new QuiesceError(`queues not quiet after ${deps.timeoutMs} ms: ${top}`);
    }
    if (polls % 20 === 0) deps.log("waiting for queues", { busy: lastBusy.length });
    await sleep(interval);
  }
}

// After a scenario, nothing it depended on may be parked: every dead-letter queue holds
// exactly what the scenario caused on purpose (usually nothing), and, once services report
// it, no outbox row is still unpublished (AUDIT.md section 5, items 2 and 3). quiesce()
// ignores dead-letter queues on purpose, so this is the check that looks at them.
import { QueuesResponseSchema } from "@ph/contracts";
import { z } from "zod";
import type { ServiceClients } from "../clients/services.js";
import { HttpStatusError, UnreachableError } from "../clients/http.js";
import { sleep } from "../time.js";
import type { ServiceName } from "../config.js";
import type { Evidence } from "../contract-shapes.js";
import { evidence } from "./types.js";

// Added to /ops/queues by the platform hardening package; read when present.
const OutboxSchema = z.object({ outbox: z.object({ unpublished: z.number().int().nonnegative(), oldestAgeMs: z.number().nonnegative().nullable().optional() }).optional() }).loose();

export interface ServiceBacklog {
  service: ServiceName;
  deadLetters: { name: string; count: number }[];
  outboxUnpublished: number | null;   // null: not reported by this service yet
}

// An error answer (a 500 when the broker's management API missed its window) is asked again twice, a second
// and two seconds later; a third error is thrown. An unreachable service is reported as such, not retried.
async function readQueues(client: ServiceClients[ServiceName], delays: readonly number[] = [1000, 2000]): Promise<unknown> {
  for (let i = 0; ; i++) {
    try {
      return await client.http.get<unknown>("/ops/queues");
    } catch (err) {
      if (!(err instanceof HttpStatusError) || err.status < 500 || i >= delays.length) throw err;
      await sleep(delays[i] as number);
    }
  }
}

export async function readBacklog(api: ServiceClients): Promise<{ backlogs: ServiceBacklog[]; unreachable: ServiceName[] }> {
  const backlogs: ServiceBacklog[] = [];
  const unreachable: ServiceName[] = [];
  for (const [service, client] of Object.entries(api) as [ServiceName, ServiceClients[ServiceName]][]) {
    let raw: unknown;
    try {
      raw = await readQueues(client);
    } catch (err) {
      if (err instanceof UnreachableError) { unreachable.push(service); continue; }
      throw err;
    }
    const queues = QueuesResponseSchema.parse(raw).queues;
    backlogs.push({
      service,
      deadLetters: queues.filter((q) => q.name.endsWith(".dlq")).map((q) => ({ name: q.name, count: q.ready + q.unacked })),
      outboxUnpublished: OutboxSchema.parse(raw).outbox?.unpublished ?? null,
    });
  }
  return { backlogs, unreachable };
}

export function evaluateDeadLetters(backlogs: readonly ServiceBacklog[], expected: Readonly<Record<string, number>>): Evidence {
  const bad: unknown[] = [];
  const seen = new Map<string, number>();
  for (const b of backlogs) for (const q of b.deadLetters) seen.set(q.name, q.count);
  for (const [name, count] of seen) if (count !== (expected[name] ?? 0)) bad.push({ queue: name, messages: count, expected: expected[name] ?? 0 });
  return evidence("public-api", "dead-letter queues hold only what the scenario caused on purpose", seen.size, bad);
}

export function evaluateOutbox(backlogs: readonly ServiceBacklog[]): Evidence {
  const reported = backlogs.filter((b) => b.outboxUnpublished !== null);
  const bad = reported.filter((b) => (b.outboxUnpublished ?? 0) > 0).map((b) => ({ service: b.service, unpublished: b.outboxUnpublished }));
  return evidence("public-api", "no outbox row left unpublished", reported.length, bad);
}

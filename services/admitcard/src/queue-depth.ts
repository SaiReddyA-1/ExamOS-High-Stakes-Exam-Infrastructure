import type { Config } from "@ph/platform";
import type { QueueDepth } from "./domain/card.js";

/**
 * Reads ready and unacknowledged counts of one queue from the RabbitMQ management API of this process's vhost.
 * The API refreshes about every 5 seconds, which is fine for a sweeper that looks at 2 minute old jobs.
 * Throws when the API is unreachable: the sweeper then does nothing this round instead of guessing.
 */
export async function queueDepth(config: Config, queue: string): Promise<QueueDepth> {
  const vhost = encodeURIComponent(config.RABBITMQ_VHOST);
  const res = await fetch(`${config.MGMT_BASE_URL}/api/queues/${vhost}/${encodeURIComponent(queue)}`, {
    headers: { authorization: config.MGMT_AUTH },
    signal: AbortSignal.timeout(3000),
  });
  if (res.status === 404) return { ready: 0, unacked: 0 };
  if (!res.ok) throw new Error(`management API ${res.status}`);
  const body = (await res.json()) as { messages_ready?: number; messages_unacknowledged?: number };
  return { ready: body.messages_ready ?? 0, unacked: body.messages_unacknowledged ?? 0 };
}

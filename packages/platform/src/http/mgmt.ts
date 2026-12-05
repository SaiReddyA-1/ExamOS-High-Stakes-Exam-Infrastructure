import type { Config } from "../config.js";

export interface TakenMessage {
  payload: string;
  properties: Record<string, unknown>;
}

/** Small client for the RabbitMQ management API of this process's own vhost. */
export function createMgmtClient(config: Config) {
  const vhost = encodeURIComponent(config.RABBITMQ_VHOST);
  const call = (method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${config.MGMT_BASE_URL}/api${path}`, {
      method,
      headers: { authorization: config.MGMT_AUTH, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });

  return {
    async depth(queue: string): Promise<{ exists: boolean; ready: number; unacked: number; consumers: number }> {
      const res = await call("GET", `/queues/${vhost}/${encodeURIComponent(queue)}`);
      if (res.status === 404) return { exists: false, ready: 0, unacked: 0, consumers: 0 };
      if (!res.ok) throw new Error(`management API ${res.status}`);
      const q = (await res.json()) as { messages_ready?: number; messages_unacknowledged?: number; consumers?: number };
      return { exists: true, ready: q.messages_ready ?? 0, unacked: q.messages_unacknowledged ?? 0, consumers: q.consumers ?? 0 };
    },

    /** Removes every ready message of a queue; a missing queue is fine. */
    async purge(queue: string): Promise<void> {
      const res = await call("DELETE", `/queues/${vhost}/${encodeURIComponent(queue)}/contents`);
      if (!res.ok && res.status !== 404) throw new Error(`management API ${res.status}`);
    },

    /** Takes up to `count` messages off a queue (removing them) and returns their payload and properties. */
    async take(queue: string, count: number): Promise<TakenMessage[]> {
      const res = await call("POST", `/queues/${vhost}/${encodeURIComponent(queue)}/get`, {
        count,
        ackmode: "ack_requeue_false",
        encoding: "auto",
        truncate: 50_000_000,
      });
      if (!res.ok) throw new Error(`management API ${res.status}`);
      return (await res.json()) as TakenMessage[];
    },

    /** Publishes through the default exchange so the message lands in exactly one queue. */
    async publishToQueue(queue: string, payload: string, properties: Record<string, unknown>): Promise<boolean> {
      const res = await call("POST", `/exchanges/${vhost}/amq.default/publish`, {
        routing_key: queue,
        payload,
        payload_encoding: "string",
        properties,
      });
      if (!res.ok) throw new Error(`management API ${res.status}`);
      return ((await res.json()) as { routed?: boolean }).routed === true;
    },
  };
}
export type MgmtClient = ReturnType<typeof createMgmtClient>;

import type { Config } from "../config.js";
import { HttpError } from "./errors.js";

export interface TakenMessage {
  payload: string;
  properties: Record<string, unknown>;
}

/** Reads and small writes answer fast; a short limit keeps /ops/queues responsive when the broker is not. */
export const MGMT_TIMEOUT_MS = 3000;
/**
 * Emptying a queue deletes every message on disk: tens of thousands of persistent messages (a queue with no
 * consumer after a large run) take the broker longer than 3 s on a busy laptop, and a reset must not fail on it.
 */
export const MGMT_PURGE_TIMEOUT_MS = 60_000;
/**
 * A depth read that times out or meets a gateway error is tried again after these pauses: an overloaded broker
 * (laptop at full CPU, heartbeat timeouts) misses one 3 s window now and then. Three attempts end within about
 * 10.3 s, inside the runner's 15 s request limit. Only reads repeat: take and publish are not idempotent.
 */
export const MGMT_READ_RETRY_DELAYS_MS = [300, 1000] as const;

const transient = (err: unknown): boolean =>
  err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || err.name === "TypeError");

/** Runs an idempotent management read, retrying timeouts, network errors and 502 to 504, then fails with a clear 500. */
export async function retryRead(label: string, attempt: () => Promise<Response>, delays: readonly number[] = MGMT_READ_RETRY_DELAYS_MS): Promise<Response> {
  let last = "";
  for (let i = 0; i <= delays.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, delays[i - 1]));
    try {
      const res = await attempt();
      if (res.status < 502 || res.status > 504) return res;
      last = `status ${res.status}`;
    } catch (err) {
      if (!transient(err)) throw err;
      last = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
  }
  // 500, not 503: a caller must never read "management API unavailable" as "this service is down, skip it".
  throw new HttpError(500, "MGMT_UNAVAILABLE", `RabbitMQ management API did not answer ${label} after ${delays.length + 1} attempts (last: ${last})`);
}

/** Small client for the RabbitMQ management API of this process's own vhost. */
export function createMgmtClient(config: Config) {
  const vhost = encodeURIComponent(config.RABBITMQ_VHOST);
  const call = (method: string, path: string, body?: unknown, timeoutMs = MGMT_TIMEOUT_MS): Promise<Response> =>
    fetch(`${config.MGMT_BASE_URL}/api${path}`, {
      method,
      headers: { authorization: config.MGMT_AUTH, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

  return {
    async depth(queue: string): Promise<{ exists: boolean; ready: number; unacked: number; consumers: number }> {
      const res = await retryRead(`GET queue ${queue}`, () => call("GET", `/queues/${vhost}/${encodeURIComponent(queue)}`));
      if (res.status === 404) return { exists: false, ready: 0, unacked: 0, consumers: 0 };
      if (!res.ok) throw new Error(`management API ${res.status}`);
      const q = (await res.json()) as { messages_ready?: number; messages_unacknowledged?: number; consumers?: number };
      return { exists: true, ready: q.messages_ready ?? 0, unacked: q.messages_unacknowledged ?? 0, consumers: q.consumers ?? 0 };
    },

    /** Removes every ready message of a queue; a missing queue is fine. */
    async purge(queue: string): Promise<void> {
      const res = await call("DELETE", `/queues/${vhost}/${encodeURIComponent(queue)}/contents`, undefined, MGMT_PURGE_TIMEOUT_MS);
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

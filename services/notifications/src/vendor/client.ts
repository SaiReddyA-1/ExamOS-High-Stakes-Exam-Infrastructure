import { currentTraceId } from "@ph/platform";
import type { Channel } from "../domain/message.js";

export type SendResult =
  | { kind: "accepted"; messageRef: string }
  | { kind: "rate_limited"; retryAfterMs: number }
  /** the vendor answered and did not take the message (5xx) */
  | { kind: "refused"; status: number }
  /** the vendor says this message can never be sent (4xx other than 429) */
  | { kind: "rejected"; status: number }
  /** timeout or broken connection: the vendor may or may not have the message */
  | { kind: "unknown" };

export type QueryResult = { kind: "found"; status: "accepted" | "delivered"; messageRef: string } | { kind: "missing" } | { kind: "unavailable" };

const PATH: Record<Channel, string> = { sms: "/sms/messages", whatsapp: "/whatsapp/messages" };

export interface VendorClient {
  send(channel: Channel, body: Record<string, unknown>): Promise<SendResult>;
  query(channel: Channel, clientRef: string): Promise<QueryResult>;
}

function headers(): Record<string, string> {
  return { "content-type": "application/json", "x-trace-id": currentTraceId() };
}

function retryAfterMs(res: Response): number {
  const seconds = Number(res.headers.get("retry-after") ?? "1");
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 10) * 1000 : 1000;
}

/** HTTP client of the two vendors. Every call has a real-time timeout; a write carries the client reference. */
export function createVendorClient(urls: Record<Channel, string>, timeoutMs: number): VendorClient {
  return {
    async send(channel, body) {
      try {
        const res = await fetch(`${urls[channel]}${PATH[channel]}`, {
          method: "POST", headers: headers(), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 202 || res.status === 200) {
          const json = (await res.json()) as { messageRef?: unknown };
          return { kind: "accepted", messageRef: typeof json.messageRef === "string" ? json.messageRef : "unknown" };
        }
        await res.arrayBuffer();
        if (res.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(res) };
        if (res.status >= 500) return { kind: "refused", status: res.status };
        return { kind: "rejected", status: res.status };
      } catch {
        return { kind: "unknown" };
      }
    },
    async query(channel, clientRef) {
      try {
        const res = await fetch(`${urls[channel]}${PATH[channel]}/${encodeURIComponent(clientRef)}`, { headers: headers(), signal: AbortSignal.timeout(timeoutMs) });
        if (res.status === 404) return { kind: "missing" };
        if (!res.ok) return { kind: "unavailable" };
        const json = (await res.json()) as { status?: unknown; messageRef?: unknown };
        const status = json.status === "delivered" ? "delivered" : "accepted";
        return { kind: "found", status, messageRef: typeof json.messageRef === "string" ? json.messageRef : "unknown" };
      } catch {
        return { kind: "unavailable" };
      }
    },
  };
}

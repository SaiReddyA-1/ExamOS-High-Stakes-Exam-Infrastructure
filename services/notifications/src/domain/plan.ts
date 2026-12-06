import type { Channel, NotificationKind } from "./message.js";

export const BULK_PRIORITY = 1;
export const URGENT_PRIORITY = 5;

/**
 * The notification a snapshot entry earns, or null for none. Every entry of a provisional or final revision gets
 * `result`; a correction notifies only the entries that changed, as `result_corrected`.
 */
export function kindForEntry(revisionKind: "provisional" | "final" | "correction", changed: boolean): NotificationKind | null {
  if (revisionKind !== "correction") return "result";
  return changed ? "result_corrected" : null;
}

/** Selected candidates and reissue notices go first (queue priority 5), everyone else is bulk (1). */
export function priorityFor(kind: NotificationKind, selected: boolean): number {
  return kind === "admit_card_reissued" || selected ? URGENT_PRIORITY : BULK_PRIORITY;
}

/** WhatsApp is the primary channel only for candidates who opted in; everyone else starts with SMS. */
export function primaryChannel(whatsappOptIn: boolean): Channel {
  return whatsappOptIn ? "whatsapp" : "sms";
}

export function otherChannel(channel: Channel): Channel {
  return channel === "sms" ? "whatsapp" : "sms";
}

export const jobQueueFor = (channel: Channel): "notify.sms" | "notify.whatsapp" => (channel === "sms" ? "notify.sms" : "notify.whatsapp");

/** Business time (epoch ms) by which a delivery accepted at `acceptedAtMs` must be confirmed. */
export function confirmByMs(acceptedAtMs: number, timeoutMs: number): number {
  return acceptedAtMs + timeoutMs;
}

/** What to do with a delivery job that found its row in `status` (see claim in jobs/send.ts). */
export type ClaimAction = "send" | "take_over" | "wait" | "done";

export function claimAction(status: string, secondsSinceSending: number | null, takeoverSeconds: number): ClaimAction {
  if (status === "queued") return "send";
  if (status === "sending") return secondsSinceSending !== null && secondsSinceSending >= takeoverSeconds ? "take_over" : "wait";
  return "done";
}

export type NotificationKind = "result" | "result_corrected" | "admit_card_reissued";
export type Channel = "sms" | "whatsapp";

/** What a message says about each kind. No marks, ranks or outcomes: the message is only a pointer to the site. */
const SUBJECT: Record<NotificationKind, string> = {
  result: "A result notice is ready",
  result_corrected: "A corrected result notice is ready",
  admit_card_reissued: "A new admit card is ready",
};

const PAGE: Record<NotificationKind, string> = {
  result: "messages",
  result_corrected: "messages",
  admit_card_reissued: "messages",
};

/** The one link a message carries: the candidate signs in and reads the rest there. */
export function linkFor(kind: NotificationKind, baseUrl: string): string {
  return `${baseUrl}/${PAGE[kind]}`;
}

/** SMS text. The candidate id is the only personal detail it holds. */
export function smsText(kind: NotificationKind, candidateId: string, baseUrl: string): string {
  return `ParikshaHub: ${SUBJECT[kind]} for candidate ${candidateId}. Sign in to read it: ${linkFor(kind, baseUrl)}`;
}

/**
 * WhatsApp always uses the transactional notice template (conflict C14): it needs no marketing opt-in, so the
 * fallback can reach candidates who did not opt in. Parameters are the candidate id, the kind and the link.
 */
export function whatsappMessage(kind: NotificationKind, candidateId: string, baseUrl: string): { template: string; params: Record<string, string> } {
  return { template: "ph_transactional_notice", params: { candidateId, kind, link: linkFor(kind, baseUrl) } };
}

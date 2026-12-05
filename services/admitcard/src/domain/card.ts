import { randomBytes } from "node:crypto";

export const ADMIT_CARDS_BUCKET = "admit-cards";
export const PHOTOS_BUCKET = "photos";

/** 128 random bits as base64url (22 characters). Unguessable, so the verify route needs no login. */
export function newQrToken(): string {
  return randomBytes(16).toString("base64url");
}

/** The object key is a function of the card alone, so a retry overwrites the same object. */
export function cardObjectKey(candidateId: string, version: number): string {
  return `${candidateId}/v${version}.pdf`;
}

export function verifyUrl(publicBaseUrl: string, qrToken: string): string {
  return `${publicBaseUrl}/verify/${qrToken}`;
}

/** "Asha Rao" becomes "A*** R**": first letter of every word, the rest hidden. */
export function maskName(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => {
      const chars = Array.from(word);
      return `${chars[0] ?? ""}${"*".repeat(Math.max(chars.length - 1, 0))}`;
    })
    .join(" ");
}

export interface JobFacts {
  status: "pending" | "done";
  cardVersion: number;
  /** highest card version already issued for the candidate, or 0 */
  newestIssuedVersion: number;
}

/**
 * What a worker does with a delivered job, decided from the locked job row and the cards that exist.
 * "obsolete" means a newer card exists: the job is closed without making a card, so a late delivery of
 * an old job can never replace a newer card.
 */
export function jobAction(facts: JobFacts): "skip_done" | "obsolete" | "generate" {
  if (facts.status === "done") return "skip_done";
  if (facts.newestIssuedVersion > facts.cardVersion) return "obsolete";
  return "generate";
}

export interface QueueDepth {
  ready: number;
  unacked: number;
}

export interface SweepFacts {
  /** seconds of real time since the job was last put on the queue */
  secondsSinceEnqueued: number;
  /** seconds since a worker started it, or null if none ever did */
  secondsSinceStarted: number | null;
  attempts: number;
}

export const MAX_SWEEP_ATTEMPTS = 10;

export interface SweepContext {
  depth: QueueDepth;
  /** the outbox still holds job rows the relay has not published */
  outboxJobsUnpublished: boolean;
  /** some job of this service finished within the stale window */
  recentProgress: boolean;
  staleSeconds: number;
}

/**
 * A pending job is lost, and worth sending again, only when nothing suggests it is still on its way. Either a
 * worker started it and then went silent for the whole stale window, or it was never started and three independent
 * signs agree that nothing is moving: the queue reports no messages, the relay has nothing left to publish, and
 * no job has finished for the whole window. Queue depths come from the management API, which can be well behind
 * on a busy broker, so on its own it never decides. A busy queue with a slow drain is not loss.
 */
export function isLostJob(facts: SweepFacts, ctx: SweepContext): boolean {
  if (facts.attempts >= MAX_SWEEP_ATTEMPTS) return false;
  if (facts.secondsSinceEnqueued < ctx.staleSeconds) return false;
  if (facts.secondsSinceStarted !== null) return facts.secondsSinceStarted >= ctx.staleSeconds;
  const queueEmpty = ctx.depth.ready === 0 && ctx.depth.unacked === 0;
  return queueEmpty && !ctx.outboxJobsUnpublished && !ctx.recentProgress;
}

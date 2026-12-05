import { z } from "zod";

/**
 * Every event and every job travels in this envelope. `id` names the fact, not the message:
 * the same fact published as v1 and v2 carries one id, so a consumer's inbox applies it once.
 */
export interface Envelope<T = unknown> {
  id: string;
  type: string;
  version: number;
  occurredAt: string;
  producer: string;
  traceId: string;
  subject: string;
  payload: T;
}

// Not strict: unknown top-level fields are dropped, so a newer producer cannot break an older consumer.
export const envelopeSchema = z.object({
  id: z.uuid(),
  type: z.string().min(1),
  version: z.number().int().positive(),
  occurredAt: z.iso.datetime({ offset: true }),
  producer: z.string().min(1),
  traceId: z.string().min(1),
  subject: z.string(),
  payload: z.unknown().refine((value) => value !== undefined, "payload is required"),
});

/** Routing key on the broker: `<type>.v<version>`, so a consumer binds exactly the versions it reads. */
export function routingKeyFor(type: string, version: number): string {
  return `${type}.v${version}`;
}

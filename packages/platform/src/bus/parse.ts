import type { z } from "zod";
import { envelopeSchema, getSchema, type Envelope } from "@ph/contracts";

export type Parsed = { ok: true; env: Envelope } | { ok: false; error: string };

/** What a job queue accepts: one envelope type (`job.<queue>`, version 1) and one payload schema (JOB_SCHEMAS). */
export interface JobContract {
  type: string;
  schema: z.ZodType;
}

/**
 * Envelope first, then the payload: against the job contract on a job queue, otherwise against the schema
 * registered for the event's type and version. Anything that fails is an invalid message: dead-lettered at
 * once, never retried, because no later attempt can make it valid. The payload is replaced by the parsed copy.
 */
export function parseMessage(content: Buffer, job?: JobContract): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(content.toString("utf8"));
  } catch {
    return { ok: false, error: "message body is not JSON" };
  }
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false, error: `invalid envelope: ${env.error.message}` };
  if (job && (env.data.type !== job.type || env.data.version !== 1)) {
    return { ok: false, error: `job ${env.data.type} v${env.data.version} on a queue that takes ${job.type} v1` };
  }
  const schema = job ? job.schema : getSchema(env.data.type, env.data.version);
  if (!schema) return { ok: true, env: env.data };
  const payload = schema.safeParse(env.data.payload);
  if (!payload.success) return { ok: false, error: `invalid payload: ${payload.error.message}` };
  return { ok: true, env: { ...env.data, payload: payload.data } };
}
